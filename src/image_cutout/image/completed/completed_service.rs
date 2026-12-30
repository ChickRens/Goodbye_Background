//! 保存用画像の生成（エンコード）と保存・取得をまとめたサービス。

use std::{sync::Arc, time::Instant};

use crate::image_cutout::image::{
    completed::{
        background::SaveBackground,
        completed_image::CompletedImage,
        generator::generator_impl::CompletedImageGenerator,
        storage::{error::CompletedImageStorageError, storage::CompletedImageRepository},
    },
    image::{id::ImageId, image::Image},
};

pub trait CompletedService: Send + Sync {
    /// `image`（生 RGBA）を、選ばれた背景の形式にエンコードして保存する。
    fn generate_and_save(&self, image: &Image, background: SaveBackground);
    fn get(&self, image_id: ImageId) -> Result<CompletedImage, CompletedImageStorageError>;
}

#[derive(Clone)]
pub struct CompletedServiceImpl {
    transparent_generator: Arc<dyn CompletedImageGenerator>,
    white_generator: Arc<dyn CompletedImageGenerator>,
    repository: Arc<dyn CompletedImageRepository>,
}

impl CompletedService for CompletedServiceImpl {
    fn generate_and_save(&self, image: &Image, background: SaveBackground) {
        let start = Instant::now();
        let generator = match background {
            SaveBackground::Transparent => &self.transparent_generator,
            SaveBackground::White => &self.white_generator,
        };
        let completed_image = generator.generate(image);
        let end = start.elapsed();
        println!("CompletedImage generate: {:?}", end);
        self.repository.save(completed_image);
    }

    fn get(&self, image_id: ImageId) -> Result<CompletedImage, CompletedImageStorageError> {
        let completed = self.repository.get(image_id)?;
        Ok(completed.as_ref().clone())
    }
}

impl CompletedServiceImpl {
    pub fn new(
        transparent_generator: Arc<dyn CompletedImageGenerator>,
        white_generator: Arc<dyn CompletedImageGenerator>,
        completed_image_repository: Arc<dyn CompletedImageRepository>,
    ) -> Self {
        Self {
            transparent_generator,
            white_generator,
            repository: completed_image_repository,
        }
    }
}

#[cfg(test)]
mod completed_service_test {
    use std::{sync::Arc, time::Instant};

    use super::{CompletedService, CompletedServiceImpl};
    use crate::{
        image_cutout::image::{
            completed::{
                background::SaveBackground,
                completed_image::CompletedImageFormat,
                generator::{
                    generator::WebPCompletedImageGenerator,
                    white_jpeg_generator::WhiteJpegCompletedImageGenerator,
                },
                storage::storage_impl::CompletedRepositoryInMemory,
            },
            image::{id::ImageId, image::Image, raw_data::ImageData, size::ImageSize},
        },
        maintenance::deleting_expired_entries::clock::clock_impl::FakeClock,
    };

    // 点を打たずに保存すると、同じ ImageId で何度も保存される。背景を選び直したら、最後に選んだ形式で返すこと。
    #[test]
    fn saves_in_the_chosen_format_even_when_the_same_image_is_saved_again() {
        let service = CompletedServiceImpl::new(
            Arc::new(WebPCompletedImageGenerator::new()),
            Arc::new(WhiteJpegCompletedImageGenerator::new()),
            Arc::new(CompletedRepositoryInMemory::new(FakeClock::new(
                Instant::now(),
            ))),
        );
        let image_id = ImageId::new();
        let image = Image::new(
            ImageData::new(vec![0; 8 * 8 * 4]),
            image_id,
            ImageSize::new(8, 8).unwrap(),
        );

        for (background, format) in [
            (SaveBackground::Transparent, CompletedImageFormat::WebP),
            (SaveBackground::White, CompletedImageFormat::Jpeg),
            (SaveBackground::Transparent, CompletedImageFormat::WebP),
        ] {
            service.generate_and_save(&image, background);
            assert_eq!(service.get(image_id).unwrap().format(), format);
        }
    }
}
