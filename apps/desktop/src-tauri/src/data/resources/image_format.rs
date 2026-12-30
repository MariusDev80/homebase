//! Pure header inspection of the images a resource article may hold: WebP and GIF
//! (docs/specs/resources.md §2.6). No I/O. The input is untrusted: every read goes through
//! `get`, and no arithmetic on a length read from the file can overflow.

use crate::backup::fsutil::image_signature_matches;

#[cfg(test)]
#[path = "image_format_tests.rs"]
mod tests;

/// Largest accepted image. Distinct from the backup limit, which covers any restored image.
pub(crate) const MAX_IMAGE_BYTES: usize = 5 * 1024 * 1024;

const MAX_WEBP_SIDE: u32 = 2_048;
const MAX_GIF_SIDE: u32 = 4_096;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageFormat {
    Webp,
    Gif,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ImageInfo {
    pub format: ImageFormat,
    pub width: u32,
    pub height: u32,
}

/// Format and dimensions of an acceptable WebP or GIF, `None` for anything else.
pub(crate) fn inspect(bytes: &[u8]) -> Option<ImageInfo> {
    // An empty input matches no signature.
    if bytes.len() > MAX_IMAGE_BYTES {
        return None;
    }
    if image_signature_matches("webp", bytes) {
        inspect_webp(bytes)
    } else if image_signature_matches("gif", bytes) {
        inspect_gif(bytes)
    } else {
        None
    }
}

/// Only the logical screen size is read; the content is kept as is.
fn inspect_gif(bytes: &[u8]) -> Option<ImageInfo> {
    let width = u32::from(u16::from_le_bytes(array(bytes, 6)?));
    let height = u32::from(u16::from_le_bytes(array(bytes, 8)?));
    bounded(ImageFormat::Gif, (width, height), MAX_GIF_SIDE)
}

/// Walks every RIFF chunk: a still image with an optional extended header, alpha plane and
/// colour profile. Metadata, animation and unknown chunks are refused.
fn inspect_webp(bytes: &[u8]) -> Option<ImageInfo> {
    const RIFF_HEADER: usize = 12;
    let riff_size = usize::try_from(u32::from_le_bytes(array(bytes, 4)?)).ok()?;
    if riff_size.checked_add(8)? != bytes.len() {
        return None;
    }

    let mut canvas = None;
    let mut image = None;
    let mut at = RIFF_HEADER;
    while at < bytes.len() {
        let tag: [u8; 4] = array(bytes, at)?;
        let size = u32::from_le_bytes(array(bytes, at.checked_add(4)?)?);
        let size = usize::try_from(size).ok()?;
        let start = at.checked_add(8)?;
        let end = start.checked_add(size)?;
        let payload = bytes.get(start..end)?;
        match &tag {
            b"VP8X" if at == RIFF_HEADER => canvas = Some(vp8x_dimensions(payload)?),
            b"VP8 " if image.is_none() => image = Some(vp8_dimensions(payload)?),
            b"VP8L" if image.is_none() => image = Some(vp8l_dimensions(payload)?),
            b"ALPH" | b"ICCP" => {}
            _ => return None,
        }
        // An odd payload is followed by one padding byte, which must be there.
        at = end.checked_add(size % 2)?;
    }
    if at != bytes.len() {
        return None;
    }

    let image = image?;
    if canvas.is_some_and(|canvas| canvas != image) {
        return None;
    }
    bounded(ImageFormat::Webp, image, MAX_WEBP_SIDE)
}

/// Flags (1 byte), reserved (3), then width - 1 and height - 1 on 24 bits each.
fn vp8x_dimensions(payload: &[u8]) -> Option<(u32, u32)> {
    if payload.len() != 10 {
        return None;
    }
    let side = |at| {
        let [a, b, c] = array(payload, at)?;
        u32::from_le_bytes([a, b, c, 0]).checked_add(1)
    };
    Some((side(4)?, side(7)?))
}

/// Lossy key frame: frame tag (3 bytes), start code, then width and height on 16 bits each,
/// whose two high bits are a scaling hint (RFC 6386 §9.1).
fn vp8_dimensions(payload: &[u8]) -> Option<(u32, u32)> {
    if array(payload, 3)? != [0x9D, 0x01, 0x2A] {
        return None;
    }
    let side = |at| Some(u32::from(u16::from_le_bytes(array(payload, at)?) & 0x3FFF));
    Some((side(6)?, side(8)?))
}

/// Lossless: signature byte, then width - 1 and height - 1 on 14 bits each.
fn vp8l_dimensions(payload: &[u8]) -> Option<(u32, u32)> {
    if payload.first() != Some(&0x2F) {
        return None;
    }
    let bits = u32::from_le_bytes(array(payload, 1)?);
    Some(((bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1))
}

fn array<const N: usize>(bytes: &[u8], at: usize) -> Option<[u8; N]> {
    bytes.get(at..at.checked_add(N)?)?.try_into().ok()
}

fn bounded(format: ImageFormat, (width, height): (u32, u32), max: u32) -> Option<ImageInfo> {
    let sides = 1..=max;
    (sides.contains(&width) && sides.contains(&height)).then_some(ImageInfo {
        format,
        width,
        height,
    })
}
