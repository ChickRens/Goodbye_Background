//! 元の写真の追加のエラー。

use crate::{
    image_cutout::image::original::original_repository::error::OriginalImageRepositoryError,
    image_cutout::image_io::upload::image_loader::error::LoadingError,
    image_cutout::session::{error::FullImageError, repository::error::SessionRepositoryError},
    parent_error,
};

parent_error!(
    pub enum AttachFullImageUseCaseError {
        SessionRepository(SessionRepositoryError),
        ImageRepository(OriginalImageRepositoryError),
        Loader(LoadingError),
        FullImage(FullImageError),
    }
);
