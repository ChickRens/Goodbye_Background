//! SAM2.1 (hiera_small) を ONNX Runtime (`ort` クレート) で動かすセグメンタ。
//!
//! モデルは3分割で、`models/` に置く（git 管理外。`scripts/*_export.py` で生成する）:
//! - `sam2.1_hiera_small_image_encoder.onnx`  : 画像 [1,3,1024,1024]（0〜1 の RGB）→ 特徴量3つ
//!   （ImageNet の mean/std 正規化はモデル内部で行うので、Rust 側は /255 するだけ）
//! - `sam2.1_hiera_small_prompt_encoder.onnx` : ポイント + 前回マスク → sparse/dense 埋め込み
//! - `sam2.1_hiera_small_mask_decoder.onnx`   : 特徴量 + 埋め込み + image_pe → マスク [1,1,256,256]
//! - `image_pe.bin` : 位置エンコーディング [1,256,64,64] の f32 生バイナリ（`scripts/image_pe_generate.py`）
//!
//! 推論の流れ（`_inference`）:
//! ```text
//! ポイント(元画像座標) --_scale_prompt--> 1024座標 --prompt encoder--> sparse/dense
//! 前回マスク(あれば) ------------------------------^
//! StaticContext(特徴量) + sparse/dense + image_pe --mask decoder--> Mask(256x256 ロジット)
//! Mask --市松模様を消す・resize--> 出力サイズ（ロジットのまま）--縁を写真に合わせる・毛先を拾う--> アルファに適用
//! --> 縁の背景色を消す
//! ```
//! Mask はロジットのまま `SAM2InferenceContext` に保存され、次回推論の入力になる。
//!
//! **ロジットに sigmoid を掛けてはいけない。** 256x256 のマスクを拡大すると境界のロジットは
//! なだらかな坂になり、sigmoid だと坂全体（数十 px）が半透明になって被写体の周りに「もや」がかかる
//! （2026-11 に一度入れて実画像で発生し、戻した）。`mask_smoother` の最初の `clamp(logit, 0, 1)` は
//! 「ロジット 0〜1 の狭い帯だけ半透明」= SAM2 公式の「ロジット 0 で二値化」とほぼ同じで、これが正しい。
//!
//! スレッド安全性: 各 ONNX セッションは `Arc<Mutex<Session>>`。`Clone` しても同じセッションを共有する。
//! つまり **全ユーザーの推論が1本の Mutex で直列化される**（同時アクセスが多いと待ち行列になる）。
//!
//! 命名: `_` 始まりのメソッドは内部ヘルパー（Python 風の慣習。Rust としては非標準）。

use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

use image::{DynamicImage, ImageBuffer};
use ndarray::{Array1, Array2, Array3, Array4, ArrayView3, ArrayView4, Ix3, Ix4};
use ort::{
    session::{Session, SessionOutputs, builder::GraphOptimizationLevel},
    value::{PrimitiveTensorElementType, TensorRef, TensorValueType, Value},
};
use rayon::iter::{IndexedParallelIterator, IntoParallelRefMutIterator, ParallelIterator};

use crate::{
    image_cutout::editing::segmenter::{
        error::{SegmenterLoadingError, SegmenterModelError, SegmenterRuntimeError},
        foreground_colors::ForegroundColors,
        hair_strands::HairStrands,
        mask_applier::SAM2MaskApplier,
        mask_checkerboard::remove_checkerboard,
        mask_resizer::SAM2MaskResizer,
        mask_smoother::SAM2MaskSmoother,
        sam2_data::{
            DenseEmbeddings, HighResFeatureS0, HighResFeatureS1, ImageEmbeddings, Mask,
            SAM2InferenceContext, SAM2StaticContext, SparseEmbeddings,
        },
        segmented_image::SegmentedImage,
        segmenter::ImageSegmenter,
    },
    image_cutout::image::{
        image::{image::Image, raw_data::ImageData, size::ImageSize},
        original::original_image::OriginalImage,
        segmenter_input::segmenter_input_image::SegmenterInputImage,
    },
    image_cutout::point::point::Point,
};
use std::fs::read;

/// SAM2 セグメンタ本体。起動時に1回だけ作られ、prepare/segment の両サービスで共有される。
#[derive(Clone)]
pub struct Sam2Segmenter {
    image_encoder_session: Arc<Mutex<Session>>,
    prompt_encoder_session: Arc<Mutex<Session>>,
    mask_decoder_session: Arc<Mutex<Session>>,
    /// mask decoder に毎回渡す位置エンコーディング（定数）。
    image_pe: Array4<f32>,
    /// SAM2 の入力解像度（1024 固定）。
    image_height: usize,
    image_width: usize,
}

impl Sam2Segmenter {
    pub fn new(model_dir: &str) -> Result<Self, SegmenterModelError> {
        Ok(Self {
            image_encoder_session: Arc::new(Mutex::new(Self::build_session(format!(
                "{}/sam2.1_hiera_small_image_encoder.onnx",
                model_dir
            ))?)),
            prompt_encoder_session: Arc::new(Mutex::new(Self::build_session(format!(
                "{}/sam2.1_hiera_small_prompt_encoder.onnx",
                model_dir
            ))?)),
            mask_decoder_session: Arc::new(Mutex::new(Self::build_session(format!(
                "{}/sam2.1_hiera_small_mask_decoder.onnx",
                model_dir
            ))?)),
            image_pe: {
                // 注意: ここだけ `model_dir` 引数を使わずパスがハードコードされている。
                let bin_file = read("models/image_pe.bin")
                    .map_err(|e| SegmenterModelError::ModelLoadError(e.to_string()))?;
                let data: &[f32] = bytemuck::cast_slice(&bin_file);
                Array4::from_shape_vec((1, 256, 64, 64), data.to_vec())
                    .map_err(|e| SegmenterModelError::ModelLoadError(e.to_string()))?
            },
            image_height: 1024,
            image_width: 1024,
        })
    }

    fn build_session(path: String) -> Result<Session, SegmenterModelError> {
        Ok(Session::builder()
            .map_err(|e| SegmenterModelError::ModelLoadError(e.to_string()))?
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .map_err(|e| SegmenterModelError::ModelLoadError(e.to_string()))?
            .commit_from_file(path)
            .map_err(|e| SegmenterModelError::ModelLoadError(e.to_string())))?
    }

    fn _tensor_to_array4<OutputType>(onnx_output: &SessionOutputs, name: &str) -> Array4<OutputType>
    where
        OutputType: PrimitiveTensorElementType + Clone,
    {
        let (shape, data) = onnx_output[name]
            .try_extract_tensor::<OutputType>()
            .expect("Failed to extract tensor from ONNX output");

        let dims: Vec<usize> = shape.iter().map(|x| *x as usize).collect();

        Array4::from_shape_vec(Ix4(dims[0], dims[1], dims[2], dims[3]), data.to_vec())
            .expect("Failed to create Array4 from tensor data")
    }

    fn _tensor_to_array3<OutputType>(onnx_output: &SessionOutputs, name: &str) -> Array3<OutputType>
    where
        OutputType: PrimitiveTensorElementType + Clone,
    {
        let (shape, data) = onnx_output[name]
            .try_extract_tensor::<OutputType>()
            .expect("Failed to extract tensor from ONNX output");

        let dims: Vec<usize> = shape.iter().map(|x| *x as usize).collect();

        Array3::from_shape_vec(Ix3(dims[0], dims[1], dims[2]), data.to_vec())
            .expect("Failed to create Array3 from tensor data")
    }

    /// image encoder を実行する（`/upload` 時に1回だけ。CPU だと数百ms〜数秒）。
    ///
    /// 入力は 1024x1024 の画像。RGBA → RGB にし、HWC（ピクセルごとに RGB）から
    /// CHW（R 平面・G 平面・B 平面）に並べ替えつつ 0〜1 に正規化する。
    fn _encode_image(
        &self,
        original_image: &DynamicImage,
    ) -> ort::Result<(ImageEmbeddings, HighResFeatureS0, HighResFeatureS1)> {
        assert_eq!(original_image.height(), self.image_height as u32);
        assert_eq!(original_image.width(), self.image_width as u32);

        let rgb = original_image.to_rgb8();
        let raw = rgb.as_raw();

        let mut input: Array4<f32> = Array4::zeros((1, 3, self.image_height, self.image_width));
        let slice = input.as_slice_mut().unwrap();
        let (rs, left) = slice.split_at_mut(self.image_height * self.image_width);
        let (gs, bs) = left.split_at_mut(self.image_height * self.image_width);

        rs.par_iter_mut()
            .zip(gs)
            .zip(bs)
            .enumerate()
            .for_each(|(i, ((r, g), b))| {
                let base = i * 3;

                *r = raw[base] as f32 / 255.0;
                *g = raw[base + 1] as f32 / 255.0;
                *b = raw[base + 2] as f32 / 255.0;
            });

        let mut session = self
            .image_encoder_session
            .lock()
            .expect("ImageEncoderSession Mutex is Poisoned");

        let input_value: Value<TensorValueType<f32>> = Value::from_array(input)?;
        let outputs = session.run(ort::inputs!["image" => input_value])?;

        // 出力を取得
        let image_embeddings_value: Array4<f32> =
            Self::_tensor_to_array4::<f32>(&outputs, "image_embeddings");
        let high_res_feature_s0_value: Array4<f32> =
            Self::_tensor_to_array4::<f32>(&outputs, "high_res_feature_s0");
        let high_res_feature_s1_value: Array4<f32> =
            Self::_tensor_to_array4::<f32>(&outputs, "high_res_feature_s1");

        let image_embeddings = ImageEmbeddings::new(image_embeddings_value);
        let high_res_feature_s0 = HighResFeatureS0::new(high_res_feature_s0_value);
        let high_res_feature_s1 = HighResFeatureS1::new(high_res_feature_s1_value);

        Ok((image_embeddings, high_res_feature_s0, high_res_feature_s1))
    }

    /// ポイント座標を current サイズ → target サイズへ縦横独立に拡大縮小する。
    /// 元画像座標 → 1024x1024 座標の変換に使う（入力画像もアスペクト比無視で引き伸ばしているため整合する）。
    fn _scale_prompt(
        points_coords: Vec<(f32, f32)>,
        current_height: u16,
        current_width: u16,
        target_height: u16,
        target_width: u16,
    ) -> Vec<(f32, f32)> {
        let height_scale = target_height as f64 / current_height as f64;
        let width_scale = target_width as f64 / current_width as f64;

        let mut scaled_points_coords: Vec<(f32, f32)> = Vec::with_capacity(points_coords.len());

        for coords in points_coords {
            let x = coords.0 as f64 * width_scale;
            let y = coords.1 as f64 * height_scale;

            scaled_points_coords.push((x as f32, y as f32));
        }
        scaled_points_coords
    }

    /// prompt encoder を実行する。
    ///
    /// `mask` が None（初回推論）のときはゼロ配列を渡し、`has_mask = 0.0` でモデル側に無視させる
    /// （ONNX に if 分岐を持ち込めないため。scripts/prompt_encoder_export.py 参照）。
    fn _encode_prompt(
        &self,
        points_coords: Vec<(f32, f32)>,
        points_labels: Vec<i64>,
        mask: Option<ArrayView4<f32>>,
    ) -> ort::Result<(SparseEmbeddings, DenseEmbeddings)> {
        // name: points_coords
        // tensor: float32[1,-1,2]
        // points_labels
        // name: points_labels
        // tensor: int64[1,-1]
        // masks
        // name: masks
        // tensor: float32[1,1,256,256]

        let mut session = self
            .prompt_encoder_session
            .lock()
            .expect("PromptEncoderSession Mutex is Poisoned");

        let mut input_coords: Array3<f32> = Array3::zeros((1, points_coords.len(), 2));
        for (i, coord) in points_coords.iter().enumerate() {
            input_coords[[0, i, 0]] = coord.0;
            input_coords[[0, i, 1]] = coord.1;
        }

        let mut input_labels: Array2<i64> = Array2::zeros((1, points_labels.len()));
        for (i, label) in points_labels.iter().enumerate() {
            input_labels[[0, i]] = *label;
        }

        let none_binding: Array4<f32> = Array4::zeros((1, 1, 256, 256));
        let input_mask: ArrayView4<f32> = match mask {
            Some(mask) => mask,
            None => none_binding.view(),
        };
        let has_mask: Array1<f32> = Array1::from_vec(vec![if mask.is_some() { 1.0 } else { 0.0 }]);

        let outputs = session.run(ort::inputs![
                "point_coords" => TensorRef::from_array_view(&input_coords)?,
                "point_labels" => TensorRef::from_array_view(&input_labels)?,
                "mask"          => TensorRef::from_array_view(input_mask)?,
                "has_mask" => TensorRef::from_array_view(&has_mask)?])?;

        let sparse_embeddings_value: Array3<f32> =
            Self::_tensor_to_array3::<f32>(&outputs, "sparse_embeddings");
        let dense_embeddings_value: Array4<f32> =
            Self::_tensor_to_array4::<f32>(&outputs, "dense_embeddings");

        let sparse_embeddings = SparseEmbeddings::new(sparse_embeddings_value);
        let dense_embeddings = DenseEmbeddings::new(dense_embeddings_value);

        Ok((sparse_embeddings, dense_embeddings))
    }

    /// mask decoder を実行し、256x256 のマスク（ロジット）を得る。
    /// multimask_output=False でエクスポートされているので、出力マスクは1枚だけ。
    fn _decode_mask(
        &self,
        image_embeddings: &ImageEmbeddings,
        sparse_embeddings: &SparseEmbeddings,
        dense_embeddings: &DenseEmbeddings,
        high_res_feature_s0: &HighResFeatureS0,
        high_res_feature_s1: &HighResFeatureS1,
    ) -> ort::Result<Mask> {
        // Input

        // image_embeddings
        // name: image_embeddings
        // tensor: float32[1,256,64,64]

        // image_pe
        // name: image_pe
        // tensor: float32[1,256,64,64]

        // sparse_prompt_embeddings
        // name: sparse_prompt_embeddings
        // tensor: float32[1,4,256]

        // dense_prompt_embeddings
        // name: dense_prompt_embeddings
        // tensor: float32[1,256,64,64]

        // high_res_feature_s0
        // name: high_res_feature_s0
        // tensor: float32[1,32,256,256]

        // high_res_feature_s1
        // name: high_res_feature_s1
        // tensor: float32[1,64,128,128]

        // Output

        // masks
        // name: masks
        // tensor: float32[1,1,256,256]

        // iou_pred
        // name: iou_pred
        // tensor: float32[1,1]

        // sam_tokens_out
        // name: sam_tokens_out
        // tensor: float32[1,1,256]

        // object_score_logits
        // name: object_score_logits
        // tensor: float32[1,1]

        let mut session = self
            .mask_decoder_session
            .lock()
            .expect("MaskDecoderSession Mutex is Poisoned");

        let input_image_embeddings: ArrayView4<f32> = image_embeddings.view();
        let input_sparse_embeddings: ArrayView3<f32> = sparse_embeddings.view();
        let input_dense_embeddings: ArrayView4<f32> = dense_embeddings.view();
        let input_high_res_feature_s0: ArrayView4<f32> = high_res_feature_s0.view();
        let input_high_res_feature_s1: ArrayView4<f32> = high_res_feature_s1.view();

        let outputs = session.run(ort::inputs![
            "image_embeddings" => TensorRef::from_array_view(input_image_embeddings)?,
            "image_pe" => TensorRef::from_array_view(self.image_pe.view())?,
            "sparse_prompt_embeddings" => TensorRef::from_array_view(input_sparse_embeddings)?,
            "dense_prompt_embeddings" => TensorRef::from_array_view(input_dense_embeddings)?,
            "high_res_feature_s0" => TensorRef::from_array_view(input_high_res_feature_s0)?,
            "high_res_feature_s1" => TensorRef::from_array_view(input_high_res_feature_s1)?])?;

        let mask_value: Array4<f32> = Self::_tensor_to_array4::<f32>(&outputs, "masks");

        let mask = Mask::new(mask_value);
        Ok(mask)
    }

    /// 1回分の推論（prompt encoder → mask decoder）。画像の encode は含まない。
    ///
    /// `input_scaled_points` は名前に反して **元画像座標**（"scaled" はプレビュー→元画像の変換済みの意）。
    /// ここで `original_size` を使って 1024 座標に変換する。
    fn _inference(
        &self,
        original_size: &ImageSize,
        static_context: &SAM2StaticContext,
        inference_context: &SAM2InferenceContext,
        input_scaled_points: &[Point],
    ) -> Result<Mask, SegmenterRuntimeError> {
        let (image_emb, s0, s1) = static_context.get_all_context_refs();
        let mask = inference_context.get_all_context_refs();

        let mut coords: Vec<(f32, f32)> = Vec::new();
        let mut labels: Vec<i64> = Vec::new();
        let mut mask_value: Option<ArrayView4<f32>> = None;

        for point in input_scaled_points {
            let point_x = point.coordinate().x() as f32;
            let point_y = point.coordinate().y() as f32;
            let label = point.label() as i64;
            coords.push((point_x, point_y));
            labels.push(label);
        }

        if let Some(mask) = mask {
            mask_value = Some(mask.view())
        }
        println!("before coords: {:?}", coords);

        println!("{:?}", original_size);
        let scaled_coords = Self::_scale_prompt(
            coords,
            original_size.height(),
            original_size.width(),
            self.image_height as u16,
            self.image_width as u16,
        );

        println!("after coords: {:?}", scaled_coords);

        let (sparse_emb, dense_emb) = self
            ._encode_prompt(scaled_coords, labels, mask_value)
            .map_err(|e| {
                SegmenterRuntimeError::InferenceError(format!("Prompt encoding failed: {}", e))
            })?;

        let mask = self
            ._decode_mask(&image_emb, &sparse_emb, &dense_emb, s0, s1)
            .map_err(|e| {
                SegmenterRuntimeError::InferenceError(format!("Mask decoding failed: {}", e))
            })?;

        Ok(mask)
    }

    /// マスク → 切り抜き画像（編集中の表示用）。`output_image` は通常プレビュー解像度。
    fn _generate_image_fast(
        mask: &Mask,
        output_image: &Image,
    ) -> Result<SegmentedImage, SegmenterRuntimeError> {
        Ok(Self::_cut_out(mask, output_image))
    }

    /// マスク → 切り抜き画像（保存用）。`output_image` は元の解像度の写真。
    fn _generate_image_high_quality(
        mask: &Mask,
        output_image: &Image,
    ) -> Result<SegmentedImage, SegmenterRuntimeError> {
        Ok(Self::_cut_out(mask, output_image))
    }

    /// 市松模様を消す → リサイズ → 縁を写真の輪郭に沿わせる → 毛先を拾い髪の隙間を抜く → アルファに適用
    /// → 縁に混ざった背景の色を消す。
    /// 表示用と保存用で同じ処理を通すので、編集中に見た縁がそのまま保存される（違うのは解像度だけ）。
    fn _cut_out(mask: &Mask, image: &Image) -> SegmentedImage {
        let size = image.image_size();

        let start = Instant::now();
        let clean_mask = remove_checkerboard(mask.view());
        let resized_mask = SAM2MaskResizer::resize_mask(
            &clean_mask.view(),
            size.height() as usize,
            size.width() as usize,
        );
        println!("resize image in generate image: {:?}", start.elapsed());

        let start = Instant::now();
        let mut alpha = SAM2MaskSmoother::smoothing(resized_mask.view(), image);
        println!("smooth image in generate image: {:?}", start.elapsed());

        let start = Instant::now();
        HairStrands::refine(&mut alpha, resized_mask.view(), image);
        println!("refine hair in generate image: {:?}", start.elapsed());

        let start = Instant::now();
        let mut cutout = SAM2MaskApplier::apply(image, alpha.view());
        println!("apply image in generate image: {:?}", start.elapsed());

        let start = Instant::now();
        ForegroundColors::remove_background_color(&mut cutout, size);
        println!("remove background color in generate image: {:?}", start.elapsed());

        SegmentedImage::new(ImageData::new(cutout), size.clone())
    }
}

impl ImageSegmenter for Sam2Segmenter {
    type InferenceContext = SAM2InferenceContext;
    type StaticContext = SAM2StaticContext;

    fn segment_fast(
        &self,
        input_image: &SegmenterInputImage,
        original_image: &OriginalImage,
        static_context: &Self::StaticContext,
        inference_context: &Self::InferenceContext,
        input_scaled_points: &[Point],
        output_image: &Image,
    ) -> Result<(Self::InferenceContext, SegmentedImage), SegmenterRuntimeError> {
        let start = Instant::now();
        let mask = self._inference(
            original_image.image().image_size(),
            static_context,
            inference_context,
            input_scaled_points,
        )?;
        let end = start.elapsed();
        println!("SAM2 inference: {:?}", end);

        let start = Instant::now();
        let segmented = Self::_generate_image_fast(&mask, output_image)?;
        let end = start.elapsed();
        println!("SAM2 generate image: {:?}", end);

        // 今回のマスクを次回推論のヒントとして返す（segment では履歴に保存される）。
        let inference_context = SAM2InferenceContext::new(Some(mask));

        // Ok(SegmentedImage::new(
        //     ImageData::new(applied_image),
        //     original_image.image_size().clone(),
        // ))

        Ok((inference_context, segmented))
    }

    fn segment_high_quality(
        &self,
        input_image: &SegmenterInputImage,
        original_image: &OriginalImage,
        static_context: &Self::StaticContext,
        inference_context: &Self::InferenceContext,
        input_scaled_points: &[Point],
        output_image: &Image,
    ) -> Result<(Self::InferenceContext, SegmentedImage), SegmenterRuntimeError> {
        let start = Instant::now();
        let mask = self._inference(
            original_image.image().image_size(),
            static_context,
            inference_context,
            input_scaled_points,
        )?;
        let end = start.elapsed();
        println!("SAM2 inference: {:?}", end);

        let start = Instant::now();
        let segmented = Self::_generate_image_high_quality(&mask, output_image)?;
        let end = start.elapsed();
        println!("SAM2 generate image: {:?}", end);

        let inference_context = SAM2InferenceContext::new(Some(mask));

        // Ok(SegmentedImage::new(
        //     ImageData::new(applied_image),
        //     original_image.image_size().clone(),
        // ))

        Ok((inference_context, segmented))
    }

    /// 1024x1024 の入力画像から画像特徴量を計算する（= image encoder 実行）。
    fn prepare_static_context(
        &self,
        image: &SegmenterInputImage,
    ) -> Result<Self::StaticContext, SegmenterLoadingError> {
        let image = image.image();
        let img_data = image.image_data().image();
        let rgba_image = ImageBuffer::from_raw(
            image.image_size().width() as u32,
            image.image_size().height() as u32,
            img_data.clone(),
        )
        .ok_or(SegmenterLoadingError::PreProcessError(
            "It is not Raw RGB data".to_string(),
        ))?;

        let img = DynamicImage::ImageRgba8(rgba_image);

        let (embedding, s0, s1) = self._encode_image(&img).map_err(|e| {
            SegmenterLoadingError::PreProcessError(format!("Image encoding failed: {}", e))
        })?;

        let static_context = SAM2StaticContext::new(embedding, s0, s1);
        Ok(static_context)
    }

    /// 初期の推論コンテキスト = 前回マスク無し。
    fn prepare_inference_context(
        &self,
        _image: &SegmenterInputImage,
    ) -> Result<Self::InferenceContext, SegmenterLoadingError> {
        let inference_context = SAM2InferenceContext::new(None);
        Ok(inference_context)
    }
}

#[cfg(test)]
mod sam2_test {
    use ndarray::Array4;

    use super::Sam2Segmenter;
    use crate::image_cutout::editing::segmenter::sam2_data::Mask;
    use crate::image_cutout::image::{
        completed::generator::{
            generator_impl::CompletedImageGenerator,
            white_jpeg_generator::WhiteJpegCompletedImageGenerator,
        },
        image::{id::ImageId, image::Image, raw_data::ImageData, size::ImageSize},
        original::original_image::OriginalImage,
    };

    #[test]
    fn scale_prompt_scales_points_to_target_size() {
        let points = vec![(50.0, 100.0), (10.0, 20.0)];

        let scaled = Sam2Segmenter::_scale_prompt(points, 100, 200, 200, 400);

        assert!((scaled[0].0 - 100.0).abs() < f32::EPSILON);
        assert!((scaled[0].1 - 200.0).abs() < f32::EPSILON);
        assert!((scaled[1].0 - 20.0).abs() < f32::EPSILON);
        assert!((scaled[1].1 - 40.0).abs() < f32::EPSILON);
    }

    fn make_2x2_original_image() -> OriginalImage {
        let size = ImageSize::new(2, 2).unwrap();
        let image_data = ImageData::new(vec![
            255, 0, 0, 255, // red, alpha 255
            0, 255, 0, 255, // green, alpha 255
            0, 0, 255, 255, // blue, alpha 255
            255, 255, 255, 255,
        ]);
        OriginalImage::new(Image::new(image_data, ImageId::new(), size))
    }

    // 前景（正のロジット）は不透明、背景（負のロジット）は完全に透明になること。
    #[test]
    fn generate_image_fast_keeps_foreground_and_removes_background() {
        let original_image = make_2x2_original_image();
        let mask = Mask::new(
            Array4::from_shape_vec((1, 1, 2, 2), vec![20.0, -20.0, -20.0, 20.0]).unwrap(),
        );

        let segmented =
            Sam2Segmenter::_generate_image_fast(&mask, original_image.image()).unwrap();
        let (result_image, result_size) = segmented.into_image_and_size();

        assert_eq!(&result_size, original_image.image().image_size());
        assert_eq!(
            result_image.image(),
            &vec![255, 0, 0, 255, 0, 255, 0, 0, 0, 0, 255, 0, 255, 255, 255, 255]
        );
    }

    /// 256 幅のマスクで、ロジットが左端 -10 から右端 +10 へなだらかに変化する（拡大後の境界を模擬）。
    fn ramp_logit_mask() -> Mask {
        let ramp: Vec<f32> = (0..256).map(|x| -10.0 + 20.0 * x as f32 / 255.0).collect();
        Mask::new(Array4::from_shape_vec((1, 1, 1, 256), ramp).unwrap())
    }

    /// 1 行目のうち半透明（0 < alpha < 255）の画素の割合。
    fn semi_transparent_ratio(rgba: &[u8], width: usize) -> f64 {
        let row = &rgba[..width * 4];
        let semi = row
            .chunks_exact(4)
            .filter(|pixel| pixel[3] > 0 && pixel[3] < 255)
            .count();
        semi as f64 / width as f64
    }

    fn uniform_original_image(height: u16, width: u16) -> OriginalImage {
        let size = ImageSize::new(height, width).unwrap();
        let pixels = [128u8, 128, 128, 255].repeat(height as usize * width as usize);
        OriginalImage::new(Image::new(ImageData::new(pixels), ImageId::new(), size))
    }

    // マスクを拡大すると境界のロジットはなだらかな坂になる。坂全体を半透明にすると
    // 被写体の周りに「もや」がかかる（sigmoid を掛けていた版で実際に起きた）。
    // 境界はロジット 0 付近の狭い帯だけで切り替わること。
    #[test]
    fn generate_image_fast_does_not_blur_boundary_into_haze() {
        let output = uniform_original_image(2, 2560);

        let segmented = Sam2Segmenter::_generate_image_fast(&ramp_logit_mask(), output.image())
            .unwrap();
        let (result_image, _) = segmented.into_image_and_size();

        assert!(semi_transparent_ratio(result_image.image(), 2560) < 0.1);
    }

    #[test]
    fn generate_image_high_quality_does_not_blur_boundary_into_haze() {
        let original_image = uniform_original_image(2, 2560);

        let segmented =
            Sam2Segmenter::_generate_image_high_quality(&ramp_logit_mask(), original_image.image())
                .unwrap();
        let (result_image, _) = segmented.into_image_and_size();

        assert!(semi_transparent_ratio(result_image.image(), 2560) < 0.1);
    }

    /// 左が茶色い被写体、右が水色の背景の写真。境目の 1 列は両方の色が混ざっている（カメラで撮った縁と同じ）。
    fn photo_with_mixed_edge(height: u16, width: u16) -> OriginalImage {
        let edge = width as usize / 2;
        let mut pixels = Vec::new();
        for _ in 0..height {
            for x in 0..width as usize {
                pixels.extend_from_slice(match x.cmp(&edge) {
                    std::cmp::Ordering::Less => &[60, 40, 30, 255],
                    std::cmp::Ordering::Equal => &[105, 120, 140, 255],
                    std::cmp::Ordering::Greater => &[150, 200, 250, 255],
                });
            }
        }
        let size = ImageSize::new(height, width).unwrap();
        OriginalImage::new(Image::new(ImageData::new(pixels), ImageId::new(), size))
    }

    /// 左半分が前景の 256x256 のロジット。
    fn left_half_mask() -> Mask {
        Mask::new(Array4::from_shape_fn((1, 1, 256, 256), |(_, _, _, x)| {
            // 写真の輪郭（中央）から半マスずらす。ずれは写真に合わせて直るはず
            ((127.0 - x as f32) * 6.0).clamp(-20.0, 20.0)
        }))
    }

    // 保存用の画像でも、被写体は残って背景だけが消えること（全部透明になっても気付けなかったため）。
    #[test]
    fn generate_image_high_quality_keeps_subject_and_removes_background() {
        let photo = photo_with_mixed_edge(300, 1024);

        let segmented =
            Sam2Segmenter::_generate_image_high_quality(&left_half_mask(), photo.image()).unwrap();
        let (result, size) = segmented.into_image_and_size();

        assert_eq!(&size, photo.image().image_size());
        let pixel = |x: usize| &result.image()[(150 * 1024 + x) * 4..][..4];
        assert_eq!(pixel(100), [60, 40, 30, 255]);
        let near_edge = pixel(510);
        assert!(near_edge[3] > 240, "輪郭の内側が欠けている: {near_edge:?}");
        assert!(near_edge[0].abs_diff(60) < 10 && near_edge[2].abs_diff(30) < 10, "色が変わった: {near_edge:?}");
        assert_eq!(pixel(515)[3], 0);
        assert_eq!(pixel(900)[3], 0);
    }

    // SAM2 が自信を持てない所（髪の周りなど）のロジットには 1 マスおきの明暗が出る。点々にして見せないこと。
    #[test]
    fn checkerboard_in_the_mask_does_not_become_dots() {
        let photo = uniform_original_image(512, 512);
        let mask = Mask::new(Array4::from_shape_fn((1, 1, 256, 256), |(_, _, y, x)| {
            match x {
                0..100 => 10.0,
                100..150 => 1.2 + if (y + x) % 2 == 0 { 6.0 } else { -6.0 },
                _ => -10.0,
            }
        }));

        for segmented in [
            Sam2Segmenter::_generate_image_fast(&mask, photo.image()).unwrap(),
            Sam2Segmenter::_generate_image_high_quality(&mask, photo.image()).unwrap(),
        ] {
            let (result, _) = segmented.into_image_and_size();
            let transparent = (210..290)
                .filter(|x| result.image()[(256 * 512 + x) * 4 + 3] < 250)
                .count();
            assert_eq!(transparent, 0, "点々が出ている");
        }
    }

    // 縁の混ざった画素に、背景の水色を残さないこと。
    #[test]
    fn generate_image_high_quality_leaves_no_background_color_on_the_edge() {
        let photo = photo_with_mixed_edge(300, 1024);

        let segmented =
            Sam2Segmenter::_generate_image_high_quality(&left_half_mask(), photo.image()).unwrap();
        let (result, _) = segmented.into_image_and_size();

        let edge = &result.image()[(150 * 1024 + 512) * 4..][..4];
        assert!(edge[3] > 40 && edge[3] < 215, "混ざった画素は半透明のはず: {edge:?}");
        assert!(edge[2] < 80, "背景の水色が残っている: {edge:?}");
    }

    // 白い背景で保存しても、縁に背景の水色を残さないこと（白と混ぜるのは、色を直した後の画像）。
    #[test]
    fn white_background_save_leaves_no_background_color_on_the_edge() {
        let photo = photo_with_mixed_edge(300, 1024);
        let segmented =
            Sam2Segmenter::_generate_image_high_quality(&left_half_mask(), photo.image()).unwrap();
        let (cutout, size) = segmented.into_image_and_size();
        let edge_alpha = cutout.image()[(150 * 1024 + 512) * 4 + 3] as f32 / 255.0;

        let saved = WhiteJpegCompletedImageGenerator::new()
            .generate(&Image::new(cutout, ImageId::new(), size))
            .into_image();
        let jpeg = image::load_from_memory(saved.image_data().image()).unwrap().into_rgb8();

        assert_eq!(jpeg.dimensions(), (1024, 300));
        assert_eq!(jpeg.get_pixel(900, 150).0, [255, 255, 255]);
        let edge = jpeg.get_pixel(512, 150).0;
        // 被写体の茶色（青 30）と白だけを混ぜた色。背景が残っていると、青が 50 ほど強くなる
        let blue_without_background = 30.0 * edge_alpha + 255.0 * (1.0 - edge_alpha);
        assert!(
            (edge[2] as f32 - blue_without_background).abs() < 25.0,
            "背景の水色が残っている: {edge:?}（青は {blue_without_background} のはず）"
        );
    }

    // 編集中に見ている縁と、保存される縁が同じであること。
    #[test]
    fn preview_and_saved_image_have_the_same_edge() {
        let photo = photo_with_mixed_edge(150, 600);

        let preview = Sam2Segmenter::_generate_image_fast(&left_half_mask(), photo.image()).unwrap();
        let saved = Sam2Segmenter::_generate_image_high_quality(&left_half_mask(), photo.image()).unwrap();

        assert_eq!(preview.into_image_and_size().0, saved.into_image_and_size().0);
    }
}
