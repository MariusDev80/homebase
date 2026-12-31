//! The fixtures are real encoder outputs of synthetic drawings: Chrome 159 (`canvas.toDataURL`,
//! which always adds `VP8X` and `ICCP`) and Windows GDI+ for the GIF. Simple files are rebuilt
//! from their untouched bitstream chunks.

use super::*;

const LOSSY: &[u8] = include_bytes!("fixtures/chrome-lossy.webp"); // VP8X ICCP VP8, 37x21
const LOSSLESS: &[u8] = include_bytes!("fixtures/chrome-lossless.webp"); // VP8X ICCP VP8L, 33x19
const LOSSY_ALPHA: &[u8] = include_bytes!("fixtures/chrome-lossy-alpha.webp"); // ... ALPH, 41x23
const LOSSY_P3: &[u8] = include_bytes!("fixtures/chrome-lossy-p3.webp"); // other profile, 31x27
const GIF: &[u8] = include_bytes!("fixtures/gdiplus.gif"); // GIF89a, 45x25

type Chunk = ([u8; 4], Vec<u8>);

fn chunks(file: &[u8]) -> Vec<Chunk> {
    let mut found = Vec::new();
    let mut at = 12;
    while at < file.len() {
        let size = u32::from_le_bytes(file[at + 4..at + 8].try_into().unwrap()) as usize;
        let tag = file[at..at + 4].try_into().unwrap();
        found.push((tag, file[at + 8..at + 8 + size].to_vec()));
        at += 8 + size + size % 2;
    }
    found
}

fn chunk(file: &[u8], tag: &[u8; 4]) -> Chunk {
    chunks(file)
        .into_iter()
        .find(|(found, _)| found == tag)
        .unwrap()
}

fn webp(parts: &[Chunk]) -> Vec<u8> {
    let mut body = b"WEBP".to_vec();
    for (tag, payload) in parts {
        body.extend_from_slice(tag);
        body.extend_from_slice(&(payload.len() as u32).to_le_bytes());
        body.extend_from_slice(payload);
        if payload.len() % 2 == 1 {
            body.push(0);
        }
    }
    let mut file = b"RIFF".to_vec();
    file.extend_from_slice(&(body.len() as u32).to_le_bytes());
    file.extend(body);
    file
}

fn vp8x(width: u32, height: u32) -> Chunk {
    let mut payload = vec![0; 4];
    payload.extend_from_slice(&(width - 1).to_le_bytes()[..3]);
    payload.extend_from_slice(&(height - 1).to_le_bytes()[..3]);
    (*b"VP8X", payload)
}

fn vp8(width: u16, height: u16) -> Chunk {
    let mut payload = vec![0, 0, 0, 0x9D, 0x01, 0x2A];
    payload.extend_from_slice(&width.to_le_bytes());
    payload.extend_from_slice(&height.to_le_bytes());
    (*b"VP8 ", payload)
}

fn vp8l(width: u32, height: u32) -> Chunk {
    let mut payload = vec![0x2F];
    payload.extend_from_slice(&((width - 1) | ((height - 1) << 14)).to_le_bytes());
    (*b"VP8L", payload)
}

fn gif(version: &[u8; 6], width: u16, height: u16) -> Vec<u8> {
    let mut file = version.to_vec();
    file.extend_from_slice(&width.to_le_bytes());
    file.extend_from_slice(&height.to_le_bytes());
    file
}

fn dimensions(bytes: &[u8], format: ImageFormat) -> Option<(u32, u32)> {
    inspect(bytes).map(|info| {
        assert_eq!(info.format, format);
        (info.width, info.height)
    })
}

fn webp_size(bytes: &[u8]) -> Option<(u32, u32)> {
    dimensions(bytes, ImageFormat::Webp)
}

fn gif_size(bytes: &[u8]) -> Option<(u32, u32)> {
    dimensions(bytes, ImageFormat::Gif)
}

/// Rewrites the RIFF size so that it matches the current length.
fn fix_riff_size(file: &mut [u8]) {
    let size = (file.len() - 8) as u32;
    file[4..8].copy_from_slice(&size.to_le_bytes());
}

#[test]
fn accepts_real_extended_files() {
    assert_eq!(webp_size(LOSSY), Some((37, 21)));
    assert_eq!(webp_size(LOSSLESS), Some((33, 19)));
    assert_eq!(webp_size(LOSSY_ALPHA), Some((41, 23)));
    assert_eq!(webp_size(LOSSY_P3), Some((31, 27)));
    let tags: Vec<_> = chunks(LOSSY_ALPHA).into_iter().map(|c| c.0).collect();
    assert_eq!(tags, [*b"VP8X", *b"ICCP", *b"ALPH", *b"VP8 "]);
}

#[test]
fn accepts_simple_and_alpha_only_files_built_from_real_bitstreams() {
    let lossy = webp(&[chunk(LOSSY, b"VP8 ")]);
    assert_eq!(webp_size(&lossy), Some((37, 21)));
    let lossless = webp(&[chunk(LOSSLESS, b"VP8L")]);
    assert_eq!(webp_size(&lossless), Some((33, 19)));
    let alpha = webp(&[
        vp8x(41, 23),
        chunk(LOSSY_ALPHA, b"ALPH"),
        chunk(LOSSY_ALPHA, b"VP8 "),
    ]);
    assert_eq!(webp_size(&alpha), Some((41, 23)));
}

#[test]
fn accepts_both_gif_versions() {
    assert_eq!(gif_size(GIF), Some((45, 25)));
    let mut old = GIF.to_vec();
    old[..6].copy_from_slice(b"GIF87a");
    assert_eq!(gif_size(&old), Some((45, 25)));
}

#[test]
fn ignores_the_scaling_bits_of_a_lossy_frame() {
    let file = webp(&[vp8(0xC000 | 12, 0x4000 | 34)]);
    assert_eq!(webp_size(&file), Some((12, 34)));
}

#[test]
fn refuses_metadata_animation_and_unknown_chunks() {
    for tag in [b"EXIF", b"XMP ", b"ANIM", b"ANMF", b"JUNK", b"vp8 "] {
        let file = webp(&[vp8x(8, 8), vp8(8, 8), (*tag, vec![0; 6])]);
        assert_eq!(inspect(&file), None, "{}", String::from_utf8_lossy(tag));
    }
}

#[test]
fn requires_exactly_one_image_chunk() {
    for parts in [
        vec![vp8(8, 8), vp8(8, 8)],
        vec![vp8l(8, 8), vp8l(8, 8)],
        vec![vp8(8, 8), vp8l(8, 8)],
        vec![vp8x(8, 8)],
        vec![vp8x(8, 8), (*b"ICCP", vec![0; 4])],
        vec![],
    ] {
        assert_eq!(inspect(&webp(&parts)), None);
    }
}

#[test]
fn checks_the_extended_header() {
    assert_eq!(webp_size(&webp(&[vp8x(8, 9), vp8(8, 9)])), Some((8, 9)));
    for parts in [
        vec![vp8(8, 9), vp8x(8, 9)],
        vec![(*b"ICCP", vec![0; 4]), vp8x(8, 9), vp8(8, 9)],
        vec![vp8x(8, 9), vp8x(8, 9), vp8(8, 9)],
        vec![vp8x(9, 9), vp8(8, 9)],
        vec![vp8x(8, 8), vp8(8, 9)],
        vec![vp8x(8, 9), vp8l(8, 10)],
        vec![(*b"VP8X", vec![0; 9]), vp8(1, 1)],
        vec![(*b"VP8X", vec![0; 11]), vp8(1, 1)],
    ] {
        assert_eq!(inspect(&webp(&parts)), None);
    }
}

#[test]
fn refuses_damaged_bitstream_headers() {
    let mut wrong_start = vp8(8, 8);
    wrong_start.1[3] = 0;
    let mut wrong_signature = vp8l(8, 8);
    wrong_signature.1[0] = 0;
    let short_lossy = (*b"VP8 ", vp8(8, 8).1[..9].to_vec());
    let short_lossless = (*b"VP8L", vp8l(8, 8).1[..4].to_vec());
    for part in [wrong_start, wrong_signature, short_lossy, short_lossless] {
        assert_eq!(inspect(&webp(&[part])), None);
    }
}

#[test]
fn bounds_webp_sides() {
    assert_eq!(webp_size(&webp(&[vp8(1, 2048)])), Some((1, 2048)));
    assert_eq!(webp_size(&webp(&[vp8l(2048, 1)])), Some((2048, 1)));
    for part in [
        vp8(0, 8),
        vp8(8, 0),
        vp8(2049, 8),
        vp8(8, 2049),
        vp8l(2049, 8),
        vp8l(8, 2049),
    ] {
        assert_eq!(inspect(&webp(&[part])), None);
    }
    assert_eq!(inspect(&webp(&[vp8x(2049, 8), vp8(2049, 8)])), None);
}

#[test]
fn bounds_gif_sides() {
    assert_eq!(gif_size(&gif(b"GIF89a", 1, 4096)), Some((1, 4096)));
    assert_eq!(gif_size(&gif(b"GIF87a", 4096, 1)), Some((4096, 1)));
    for (width, height) in [(0, 8), (8, 0), (4097, 8), (8, 4097)] {
        assert_eq!(inspect(&gif(b"GIF89a", width, height)), None);
    }
}

#[test]
fn refuses_a_wrong_riff_size() {
    let size = u32::from_le_bytes(LOSSY[4..8].try_into().unwrap());
    for wrong in [0, size - 1, size + 1, u32::MAX - 7, u32::MAX] {
        let mut file = LOSSY.to_vec();
        file[4..8].copy_from_slice(&wrong.to_le_bytes());
        assert_eq!(inspect(&file), None, "{wrong}");
    }
    let mut trailing = LOSSY.to_vec();
    trailing.push(0);
    assert_eq!(inspect(&trailing), None);
}

#[test]
fn refuses_extreme_chunk_sizes_and_a_missing_padding_byte() {
    for size in [u32::MAX, u32::MAX - 1, u32::MAX - 19, 0x8000_0000] {
        let mut file = webp(&[vp8(8, 8)]);
        file[16..20].copy_from_slice(&size.to_le_bytes());
        assert_eq!(inspect(&file), None, "{size}");
    }
    let mut unpadded = webp(&[vp8(8, 8), (*b"ICCP", vec![0; 3])]);
    unpadded.pop();
    fix_riff_size(&mut unpadded);
    assert_eq!(inspect(&unpadded), None);
}

#[test]
fn refuses_every_truncation_of_a_valid_webp() {
    let simple = webp(&[chunk(LOSSLESS, b"VP8L")]);
    for file in [LOSSY, LOSSLESS, LOSSY_ALPHA, LOSSY_P3, &simple] {
        for length in 0..file.len() {
            let mut cut = file[..length].to_vec();
            assert_eq!(inspect(&cut), None, "cut at {length}");
            // Same cut with a consistent RIFF size, to reach the chunk walk.
            if length >= 12 {
                fix_riff_size(&mut cut);
                assert_eq!(inspect(&cut), None, "resized cut at {length}");
            }
        }
    }
}

#[test]
fn never_panics_on_a_truncated_gif() {
    for length in 0..GIF.len() {
        // Only the header is read: ten bytes are enough.
        assert_eq!(
            inspect(&GIF[..length]).is_some(),
            length >= 10,
            "cut at {length}"
        );
    }
}

#[test]
fn refuses_other_formats_and_the_empty_input() {
    assert_eq!(inspect(b""), None);
    assert_eq!(
        inspect(b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\0\x01\0\0\0\x01"),
        None
    );
    assert_eq!(
        inspect(b"<svg xmlns=\"http://www.w3.org/2000/svg\"/>"),
        None
    );
    assert_eq!(inspect(b"RIFF\x04\0\0\0WAVE"), None);
    assert_eq!(inspect(&gif(b"GIF88a", 8, 8)), None);
}

#[test]
fn caps_the_length() {
    let mut largest = gif(b"GIF89a", 8, 8);
    largest.resize(MAX_IMAGE_BYTES, 0);
    assert_eq!(gif_size(&largest), Some((8, 8)));
    largest.push(0);
    assert_eq!(inspect(&largest), None);

    // RIFF header (12), two chunk headers (8 each) and a 10-byte bitstream header.
    let filler = (*b"ICCP", vec![0; MAX_IMAGE_BYTES - 38]);
    let mut file = webp(&[vp8(8, 8), filler]);
    assert_eq!(file.len(), MAX_IMAGE_BYTES);
    assert_eq!(webp_size(&file), Some((8, 8)));
    file.extend_from_slice(&[0, 0]);
    fix_riff_size(&mut file);
    assert_eq!(inspect(&file), None);
}
