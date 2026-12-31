//! アップロードの入力（multipart の `file` フィールドの生バイト列）。

pub struct UploadInput {
    pub image: Vec<u8>,
    /// ブラウザで縮小した画像か。true なら元の写真が後から `/upload-original` で届く。
    pub is_reduced: bool,
}

impl UploadInput {
    pub fn new(image: Vec<u8>, is_reduced: bool) -> Self {
        Self { image, is_reduced }
    }

    pub fn into_image_data(self) -> Vec<u8> {
        self.image
    }
}
