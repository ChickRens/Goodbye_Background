//! 元の写真の追加ユースケース。
//!
//! 1. セッションが「元の写真を待っている」（縮小版で始めた）ことを確かめる
//! 2. デコードし、縮小版と縦横比が同じか確かめる（違う写真を結び付けない）
//! 3. 元の写真を保存し、セッションに結び付ける。以後 `/save` はこの写真を切り抜く
//!
//! 通信が切れて送り直されることがあるので、結び付け済みでも受け付けて新しい方に置き換える。

use std::sync::Arc;

use crate::image_cutout::{
    image::{
        image::size::ImageSize,
        original::{
            original_image::OriginalImage, original_repository::repository::OriginalImageRepository,
        },
    },
    image_io::{
        attach_full_image::{error::AttachFullImageUseCaseError, input::AttachFullImageInput},
        upload::image_loader::loader::ImageLoader,
    },
    session::{
        error::FullImageError, repository::repository::SessionRepository, session::FullImage,
    },
};

pub struct AttachFullImageUseCase {
    session_repo: Arc<dyn SessionRepository>,
    image_repo: Arc<dyn OriginalImageRepository>,
    loader: Arc<dyn ImageLoader>,
}

impl AttachFullImageUseCase {
    pub fn new(
        session_repository: Arc<dyn SessionRepository>,
        image_repository: Arc<dyn OriginalImageRepository>,
        image_loader: Arc<dyn ImageLoader>,
    ) -> Self {
        Self {
            session_repo: session_repository,
            image_repo: image_repository,
            loader: image_loader,
        }
    }

    pub fn execute(&self, input: AttachFullImageInput) -> Result<(), AttachFullImageUseCaseError> {
        let (session_id, bytes) = input.into_parts();

        let session = self.session_repo.get(&session_id)?;
        if session.full_image() == FullImage::SameAsUploaded {
            return Err(FullImageError::NotExpected.into());
        }
        let reduced = self.image_repo.get(session.image_id())?;

        let full = self.loader.load(bytes)?.into_image();
        if !is_reduced_from(reduced.image().image_size(), full.image_size()) {
            return Err(FullImageError::Mismatch.into());
        }

        let full_image_id = *full.image_id();
        self.image_repo.save(OriginalImage::new(full));
        self.session_repo.save(session.with_full_image(full_image_id));
        Ok(())
    }
}

/// `reduced` が `full` を縦横比を保って縮小した大きさか。整数への丸めのずれ（1 画素）は許す。
fn is_reduced_from(reduced: &ImageSize, full: &ImageSize) -> bool {
    let (reduced_width, reduced_height) = (reduced.width() as f64, reduced.height() as f64);
    let (full_width, full_height) = (full.width() as f64, full.height() as f64);
    let expected_height = full_height * reduced_width / full_width;
    let expected_width = full_width * reduced_height / full_height;
    reduced_width <= full_width
        && reduced_height <= full_height
        && ((expected_height - reduced_height).abs() <= 1.0
            || (expected_width - reduced_width).abs() <= 1.0)
}

#[cfg(test)]
mod attach_full_image_usecase_test {
    use std::{io::Cursor, sync::Arc, time::Instant};

    use super::AttachFullImageUseCase;
    use crate::{
        image_cutout::{
            image::{
                image::{id::ImageId, image::Image, raw_data::ImageData, size::ImageSize},
                original::{
                    original_image::OriginalImage,
                    original_repository::{
                        repository::OriginalImageRepository,
                        repository_impl::OriginalImageRepositoryInMemory,
                    },
                },
            },
            image_io::{
                attach_full_image::{
                    error::AttachFullImageUseCaseError, input::AttachFullImageInput,
                },
                upload::image_loader::loader_impl::FileImageLoader,
            },
            session::{
                error::FullImageError,
                id::SessionId,
                repository::{
                    repository::SessionRepository, repository_impl::SessionRepositoryInMemory,
                },
                session::{FullImage, Session},
            },
        },
        maintenance::deleting_expired_entries::clock::clock_impl::FakeClock,
    };

    struct Fixture {
        usecase: AttachFullImageUseCase,
        session_repo: Arc<SessionRepositoryInMemory>,
        image_repo: Arc<OriginalImageRepositoryInMemory>,
        session_id: SessionId,
    }

    /// 編集用の画像（幅 200 × 高さ 150）が保存されたセッション。
    fn fixture(make_session: impl Fn(SessionId, ImageId) -> Session) -> Fixture {
        let clock = FakeClock::new(Instant::now());
        let session_repo = Arc::new(SessionRepositoryInMemory::new(clock.clone()));
        let image_repo = Arc::new(OriginalImageRepositoryInMemory::new(Arc::new(clock)));
        let (session_id, image_id) = (SessionId::new(), ImageId::new());
        image_repo.save(OriginalImage::new(Image::new(
            ImageData::new(vec![255; 200 * 150 * 4]),
            image_id,
            ImageSize::new(150, 200).unwrap(),
        )));
        session_repo.save(make_session(session_id, image_id));
        let usecase = AttachFullImageUseCase::new(
            session_repo.clone(),
            image_repo.clone(),
            Arc::new(FileImageLoader::new()),
        );
        Fixture { usecase, session_repo, image_repo, session_id }
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        image::RgbaImage::new(width, height)
            .write_to(&mut Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn attach(fixture: &Fixture, image: Vec<u8>) -> Result<(), AttachFullImageUseCaseError> {
        fixture.usecase.execute(AttachFullImageInput::new(fixture.session_id, image))
    }

    #[test]
    fn attaches_the_full_image_to_the_session() {
        let fixture = fixture(Session::awaiting_full_image);

        attach(&fixture, png(801, 600)).unwrap();

        let session = fixture.session_repo.get(&fixture.session_id).unwrap();
        let FullImage::Attached(id) = session.full_image() else {
            panic!("元の写真が結び付いていない: {:?}", session.full_image());
        };
        let full = fixture.image_repo.get(&id).unwrap();
        assert_eq!(full.image().image_size(), &ImageSize::new(600, 801).unwrap());
        // 編集に使う画像は変わらない
        let working = fixture.image_repo.get(session.image_id()).unwrap();
        assert_eq!(working.image().image_size(), &ImageSize::new(150, 200).unwrap());
    }

    // 縦横比の違う（= 別の）写真や、縮小版より小さい写真は結び付けないこと。
    #[test]
    fn rejects_an_image_that_is_not_the_original_of_the_reduced_one() {
        for (width, height) in [(600, 800), (800, 640), (100, 75)] {
            let fixture = fixture(Session::awaiting_full_image);

            let result = attach(&fixture, png(width, height));

            assert_eq!(
                result,
                Err(AttachFullImageUseCaseError::FullImage(FullImageError::Mismatch)),
                "{width}x{height}"
            );
            let session = fixture.session_repo.get(&fixture.session_id).unwrap();
            assert_eq!(session.full_image(), FullImage::Awaiting);
        }
    }

    // 元の写真で始めたセッションの写真は差し替えられないこと。
    #[test]
    fn rejects_sessions_that_already_have_the_original() {
        let fixture = fixture(Session::new);

        let result = attach(&fixture, png(800, 600));

        assert_eq!(result, Err(AttachFullImageUseCaseError::FullImage(FullImageError::NotExpected)));
    }

    // 応答が届かずに送り直されても、エラーにしないこと。
    #[test]
    fn accepts_the_same_photo_again() {
        let fixture = fixture(Session::awaiting_full_image);

        attach(&fixture, png(800, 600)).unwrap();

        assert_eq!(attach(&fixture, png(800, 600)), Ok(()));
    }
}
