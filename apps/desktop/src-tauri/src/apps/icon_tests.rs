//! Tests of `icon.rs` on synthetic PE files built in memory (`TestPe`), plus a run over real
//! executables (CA-AL-15). No binary file is committed.

#![allow(clippy::chunks_exact_to_as_chunks)] // test code: the readable form is kept

use super::icon::*;
use ico::IconImage;
use std::collections::HashMap;
use std::io::Cursor;
use std::path::{Path, PathBuf};

// ---- PNG helpers ----

fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFF_u32;
    for byte in bytes {
        crc ^= u32::from(*byte);
        for _ in 0..8 {
            crc = if crc & 1 == 1 {
                (crc >> 1) ^ 0xEDB8_8320
            } else {
                crc >> 1
            };
        }
    }
    !crc
}

fn chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
    let mut out = (data.len() as u32).to_be_bytes().to_vec();
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut checked = kind.to_vec();
    checked.extend_from_slice(data);
    out.extend_from_slice(&crc32(&checked).to_be_bytes());
    out
}

/// PNG of a `side` x `side` image whose pixel is `pixel(x, y)`.
fn png_of(side: u32, pixel: impl Fn(u32, u32) -> [u8; 4]) -> Vec<u8> {
    let mut rgba = Vec::new();
    for y in 0..side {
        for x in 0..side {
            rgba.extend_from_slice(&pixel(x, y));
        }
    }
    let mut out = Vec::new();
    IconImage::from_rgba_data(side, side, rgba)
        .write_png(&mut out)
        .expect("png");
    out
}

fn gradient(side: u32) -> impl Fn(u32, u32) -> [u8; 4] {
    move |x, y| {
        let step = |v: u32| (v * 255 / (side - 1).max(1)) as u8;
        [step(x), step(y), 128, 255]
    }
}

fn solid_png(side: u32, rgba: [u8; 4]) -> Vec<u8> {
    png_of(side, move |_, _| rgba)
}

/// The chunks of a PNG as (type, whole chunk bytes).
fn chunks_of(png: &[u8]) -> Vec<([u8; 4], Vec<u8>)> {
    let mut rest = &png[8..];
    let mut out = Vec::new();
    while !rest.is_empty() {
        let len = u32::from_be_bytes(rest[..4].try_into().unwrap()) as usize + 12;
        let kind: [u8; 4] = rest[4..8].try_into().unwrap();
        out.push((kind, rest[..len].to_vec()));
        rest = &rest[len..];
    }
    out
}

fn kinds_of(png: &[u8]) -> Vec<String> {
    chunks_of(png)
        .iter()
        .map(|(kind, _)| String::from_utf8_lossy(kind).into_owned())
        .collect()
}

/// The PNG with extra chunks inserted right after `IHDR`.
fn with_chunks(png: &[u8], extra: &[Vec<u8>]) -> Vec<u8> {
    let mut out = png[..8].to_vec();
    for (index, (_, bytes)) in chunks_of(png).iter().enumerate() {
        out.extend_from_slice(bytes);
        if index == 0 {
            for chunk in extra {
                out.extend_from_slice(chunk);
            }
        }
    }
    out
}

/// A zlib stream of fixed-Huffman matches (length 258, distance 1). Deflate cannot go beyond
/// about 1032:1, so ~1 KiB expands to ~165 KiB here, not to 100 MiB; the content is never inflated
/// by the code under test anyway, it must just be dropped.
fn zlib_bomb() -> Vec<u8> {
    const MATCHES: usize = 640;
    // BFINAL = 1, BTYPE = 01 (least significant bit first), then Huffman codes MSB first.
    let mut stream = vec![true, true, false];
    let mut code = |value: u32, count: u32| {
        for shift in (0..count).rev() {
            stream.push((value >> shift) & 1 == 1);
        }
    };
    code(0x30, 8); // literal 0
    for _ in 0..MATCHES {
        code(0xC5, 8); // length symbol 285 = 258
        code(0, 5); // distance 1
    }
    code(0, 7); // end of block
    let mut out = vec![0x78, 0x01];
    for byte_bits in stream.chunks(8) {
        let mut byte = 0_u8;
        for (index, bit) in byte_bits.iter().enumerate() {
            byte |= u8::from(*bit) << index;
        }
        out.push(byte);
    }
    let expanded = 1 + 258 * MATCHES as u32;
    out.extend_from_slice(&(((expanded % 65_521) << 16) | 1).to_be_bytes());
    out
}

// ---- DIB helpers ----

struct Dib {
    width: i32,
    height: i32,
    planes: u16,
    bits: u16,
    compression: u32,
    colors_used: u32,
    palette: Vec<u8>,
    xor: Vec<u8>,
    mask: Vec<u8>,
}

impl Dib {
    fn bytes(&self) -> Vec<u8> {
        let mut out = Vec::new();
        out.extend_from_slice(&40_u32.to_le_bytes());
        out.extend_from_slice(&self.width.to_le_bytes());
        out.extend_from_slice(&self.height.to_le_bytes());
        out.extend_from_slice(&self.planes.to_le_bytes());
        out.extend_from_slice(&self.bits.to_le_bytes());
        out.extend_from_slice(&self.compression.to_le_bytes());
        out.extend_from_slice(&[0; 12]);
        out.extend_from_slice(&self.colors_used.to_le_bytes());
        out.extend_from_slice(&[0; 4]);
        out.extend_from_slice(&self.palette);
        out.extend_from_slice(&self.xor);
        out.extend_from_slice(&self.mask);
        out
    }

    /// Mask of `side` rows, `set(x, y)` = transparent bit, rows stored bottom to top.
    fn mask_of(side: u32, set: impl Fn(u32, u32) -> bool) -> Vec<u8> {
        let row_bytes = (side as usize).div_ceil(32) * 4;
        let mut out = vec![0_u8; row_bytes * side as usize];
        for y in 0..side {
            let row = (side - 1 - y) as usize;
            for x in 0..side {
                if set(x, y) {
                    out[row * row_bytes + (x / 8) as usize] |= 0x80 >> (x % 8);
                }
            }
        }
        out
    }

    /// 32-bit BGRA, rows bottom to top.
    fn bgra(side: u32, pixel: impl Fn(u32, u32) -> [u8; 4], mask: Vec<u8>) -> Dib {
        let mut xor = Vec::new();
        for y in (0..side).rev() {
            for x in 0..side {
                let [r, g, b, a] = pixel(x, y);
                xor.extend_from_slice(&[b, g, r, a]);
            }
        }
        Dib {
            width: side as i32,
            height: 2 * side as i32,
            planes: 1,
            bits: 32,
            compression: 0,
            colors_used: 0,
            palette: Vec::new(),
            xor,
            mask,
        }
    }

    fn opaque_mask(side: u32) -> Vec<u8> {
        Dib::mask_of(side, |_, _| false)
    }
}

/// RGBA of a decoded output PNG.
fn pixels_of(png: &[u8]) -> (u32, Vec<u8>) {
    let image = IconImage::read_png(Cursor::new(png)).expect("valid png");
    assert_eq!(image.width(), image.height());
    (image.width(), image.rgba_data().to_vec())
}

fn assert_valid_icon(png: &[u8]) -> u32 {
    assert!(png.len() <= 16_384);
    let (side, rgba) = pixels_of(png);
    assert!((1..=48).contains(&side));
    assert_eq!(rgba.len() as u32, 4 * side * side);
    side
}

// ---- Resource tree and PE builders ----

const VA: u32 = 0x1000;
const TABLE: u32 = 0x8000_0000;

struct Built {
    bytes: Vec<u8>,
    /// Offset of the 16-byte data entry of (type, id).
    data_entries: HashMap<(u32, u32), usize>,
}

fn put32(out: &mut [u8], at: usize, value: u32) {
    out[at..at + 4].copy_from_slice(&value.to_le_bytes());
}

fn directory(out: &mut Vec<u8>, entries: &[(u32, u32)]) {
    out.extend_from_slice(&[0; 12]);
    out.extend_from_slice(&0_u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    for (id, target) in entries {
        out.extend_from_slice(&id.to_le_bytes());
        out.extend_from_slice(&target.to_le_bytes());
    }
}

/// Three levels (type, id, language), data blobs at the end.
type Types = [(u32, Vec<(u32, Vec<u8>)>)];

fn build_rsrc(va: u32, types: &Types) -> Built {
    let mut types: Vec<_> = types.to_vec();
    types.sort_by_key(|(id, _)| *id);
    let mut next = 16 + 8 * types.len() as u32;
    let mut type_tables = Vec::new();
    for (_, resources) in &types {
        type_tables.push(next);
        next += 16 + 8 * resources.len() as u32;
    }
    let mut lang_tables = Vec::new();
    for (_, resources) in &types {
        for _ in resources {
            lang_tables.push(next);
            next += 16 + 8;
        }
    }
    let mut data_entry_offsets = Vec::new();
    for (_, resources) in &types {
        for _ in resources {
            data_entry_offsets.push(next);
            next += 16;
        }
    }
    let mut blob_offsets = Vec::new();
    for (_, resources) in &types {
        for (_, data) in resources {
            blob_offsets.push(next);
            next += (data.len() as u32).div_ceil(4) * 4;
        }
    }
    let mut out = Vec::new();
    let roots: Vec<(u32, u32)> = types
        .iter()
        .zip(&type_tables)
        .map(|((id, _), at)| (*id, at | TABLE))
        .collect();
    directory(&mut out, &roots);
    let mut index = 0;
    for (_, resources) in &types {
        let entries: Vec<(u32, u32)> = resources
            .iter()
            .enumerate()
            .map(|(n, (id, _))| (*id, lang_tables[index + n] | TABLE))
            .collect();
        directory(&mut out, &entries);
        index += resources.len();
    }
    for entry_offset in &data_entry_offsets {
        directory(&mut out, &[(0x409, *entry_offset)]);
    }
    let mut data_entries = HashMap::new();
    let mut index = 0;
    for (type_id, resources) in &types {
        for (id, data) in resources {
            data_entries.insert((*type_id, *id), out.len());
            out.extend_from_slice(&(va + blob_offsets[index]).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&[0; 8]);
            index += 1;
        }
    }
    for (_, resources) in &types {
        for (_, data) in resources {
            out.extend_from_slice(data);
            out.resize(out.len().div_ceil(4) * 4, 0);
        }
    }
    assert_eq!(out.len() as u32, next);
    Built {
        bytes: out,
        data_entries,
    }
}

fn group_bytes(entries: &[(u32, u16, u16)]) -> Vec<u8> {
    let mut out = vec![0, 0, 1, 0];
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    for (side, bits, id) in entries {
        let byte = if *side >= 256 { 0 } else { *side as u8 };
        out.extend_from_slice(&[byte, byte, 0, 0]);
        out.extend_from_slice(&1_u16.to_le_bytes());
        out.extend_from_slice(&bits.to_le_bytes());
        out.extend_from_slice(&0_u32.to_le_bytes());
        out.extend_from_slice(&id.to_le_bytes());
    }
    out
}

/// One icon group (resource id 1) and its images.
fn icons(group: &[(u32, u16, u16)], images: &[(u16, Vec<u8>)]) -> Built {
    build_rsrc(
        VA,
        &[
            (
                3,
                images
                    .iter()
                    .map(|(id, data)| (u32::from(*id), data.clone()))
                    .collect(),
            ),
            (14, vec![(1, group_bytes(group))]),
        ],
    )
}

/// A PE file with a `.rsrc` section, with overrides to forge its headers.
struct TestPe {
    pe32_plus: bool,
    rsrc: Option<Vec<u8>>,
    declared_size: Option<u32>,
    section_size: Option<u32>,
    header_raw_ptr: Option<u32>,
    nt_offset: u32,
}

impl TestPe {
    fn new(rsrc: Vec<u8>) -> Self {
        Self {
            pe32_plus: false,
            rsrc: Some(rsrc),
            declared_size: None,
            section_size: None,
            header_raw_ptr: None,
            nt_offset: 0x40,
        }
    }

    fn without_resources() -> Self {
        let mut pe = Self::new(Vec::new());
        pe.rsrc = None;
        pe
    }

    fn pe32_plus(mut self) -> Self {
        self.pe32_plus = true;
        self
    }

    fn bytes(&self) -> Vec<u8> {
        const RAW_PTR: u32 = 0x400;
        let mut out = vec![0_u8; self.nt_offset as usize];
        out[..2].copy_from_slice(b"MZ");
        out[0x3C..0x40].copy_from_slice(&self.nt_offset.to_le_bytes());
        out.extend_from_slice(b"PE\0\0");
        let (machine, optional_size, characteristics) = if self.pe32_plus {
            (0x8664_u16, 240_u16, 0x0022_u16)
        } else {
            (0x014C_u16, 224_u16, 0x0102_u16)
        };
        out.extend_from_slice(&machine.to_le_bytes());
        out.extend_from_slice(&u16::from(self.rsrc.is_some()).to_le_bytes());
        out.extend_from_slice(&[0; 12]);
        out.extend_from_slice(&optional_size.to_le_bytes());
        out.extend_from_slice(&characteristics.to_le_bytes());
        let optional_at = out.len();
        out.resize(optional_at + optional_size as usize, 0);
        let magic: u16 = if self.pe32_plus { 0x20B } else { 0x10B };
        out[optional_at..optional_at + 2].copy_from_slice(&magic.to_le_bytes());
        let (count_at, directories_at) = if self.pe32_plus { (108, 112) } else { (92, 96) };
        put32(&mut out, optional_at + count_at, 16);
        if let Some(rsrc) = &self.rsrc {
            let declared = self.declared_size.unwrap_or(rsrc.len() as u32);
            // Directory 2 is the resource table.
            put32(&mut out, optional_at + directories_at + 16, VA);
            put32(&mut out, optional_at + directories_at + 20, declared);
            let section_size = self.section_size.unwrap_or(rsrc.len() as u32);
            let mut section = Vec::new();
            section.extend_from_slice(b".rsrc\0\0\0");
            section.extend_from_slice(&section_size.to_le_bytes());
            section.extend_from_slice(&VA.to_le_bytes());
            section.extend_from_slice(&section_size.to_le_bytes());
            section.extend_from_slice(&self.header_raw_ptr.unwrap_or(RAW_PTR).to_le_bytes());
            section.extend_from_slice(&[0; 12]);
            section.extend_from_slice(&0x4000_0040_u32.to_le_bytes());
            out.extend_from_slice(&section);
            out.resize(out.len().max(RAW_PTR as usize), 0);
            out.extend_from_slice(rsrc);
        }
        out
    }
}

fn exe(built: &Built) -> Vec<u8> {
    TestPe::new(built.bytes.clone()).bytes()
}

fn extract(file: &[u8]) -> Result<Vec<u8>, IconError> {
    extract_png(&mut Cursor::new(file.to_vec()), file.len() as u64)
}

/// One image in a single-entry group (id 7).
fn single(png: Vec<u8>, side: u32) -> Vec<u8> {
    exe(&icons(&[(side, 32, 7)], &[(7, png)]))
}

// ---- No icon ----

#[test]
fn a_pe_without_resource_directory_has_no_resource() {
    assert_eq!(
        extract(&TestPe::without_resources().bytes()),
        Err(IconError::NoResource)
    );
    assert_eq!(
        extract(&TestPe::without_resources().pe32_plus().bytes()),
        Err(IconError::NoResource)
    );
}

#[test]
fn resources_without_an_icon_group_have_no_icon() {
    let version = build_rsrc(VA, &[(16, vec![(1, vec![1, 2, 3, 4])])]);
    assert_eq!(extract(&exe(&version)), Err(IconError::NoIcon));
}

#[test]
fn files_that_are_not_pe_are_refused() {
    assert_eq!(
        extract(b"hello, this is a text file"),
        Err(IconError::NotPe)
    );
    assert_eq!(extract(b"MZ"), Err(IconError::NotPe));
    assert_eq!(extract(b""), Err(IconError::NotPe));
    let mut far = TestPe::new(Vec::new());
    far.nt_offset = 70_000;
    assert_eq!(extract(&far.bytes()), Err(IconError::NotPe));
}

// ---- Embedded PNG ----

#[test]
fn a_256_png_becomes_a_48_png_in_pe32_and_pe32_plus() {
    let built = icons(&[(256, 32, 7)], &[(7, png_of(256, gradient(256)))]);
    let a = extract(&TestPe::new(built.bytes.clone()).bytes()).expect("pe32");
    let b = extract(&TestPe::new(built.bytes).pe32_plus().bytes()).expect("pe32+");
    assert_eq!(a, b);
    assert_eq!(assert_valid_icon(&a), 48);
}

#[test]
fn side_chunks_never_reach_the_decoder_and_do_not_change_the_result() {
    let base = png_of(256, gradient(256));
    let expected = extract(&single(base.clone(), 256)).expect("plain");
    let bomb = zlib_bomb();
    assert!(bomb.len() < 1100);
    let mut iccp = b"profile\0\0".to_vec();
    iccp.extend_from_slice(&bomb);
    let mut ztxt = b"key\0\0".to_vec();
    ztxt.extend_from_slice(&bomb);
    let noisy = with_chunks(
        &base,
        &[
            chunk(b"tEXt", b"Comment\0hello"),
            chunk(b"iCCP", &iccp),
            chunk(b"zTXt", &ztxt),
            chunk(b"iTXt", b"k\0\0\0\0\0v"),
            chunk(b"eXIf", b"II*\0"),
            chunk(b"sRGB", &[0]),
        ],
    );
    assert!(kinds_of(&noisy).contains(&"iCCP".to_owned()));
    assert_eq!(extract(&single(noisy.clone(), 256)), Ok(expected));
    // Seen alone: only the allowed chunks survive.
    let clean = sanitize_png(&noisy).expect("sanitized");
    let kinds = kinds_of(&clean);
    for kind in &kinds {
        assert!(
            ["IHDR", "PLTE", "tRNS", "IDAT", "IEND", "sRGB", "gAMA", "pHYs"]
                .contains(&kind.as_str()),
            "{kind} survived"
        );
    }
    assert!(kinds.contains(&"sRGB".to_owned()));
    assert!(clean.len() < noisy.len());
    // Known ancillary chunks with the wrong length are dropped too.
    let odd = with_chunks(&base, &[chunk(b"sRGB", &[0, 0]), chunk(b"gAMA", &[1])]);
    let kinds = kinds_of(&sanitize_png(&odd).expect("sanitized"));
    assert!(!kinds.contains(&"sRGB".to_owned()) && !kinds.contains(&"gAMA".to_owned()));
}

#[test]
fn an_unknown_critical_chunk_or_trailing_bytes_refuse_the_image() {
    let base = png_of(64, gradient(64));
    let critical = with_chunks(&base, &[chunk(b"ABCD", b"x")]);
    assert_eq!(sanitize_png(&critical), Err(IconError::BadImage));
    assert_eq!(extract(&single(critical, 64)), Err(IconError::NoIcon));
    let mut trailing = base.clone();
    trailing.extend_from_slice(b"junk");
    assert_eq!(sanitize_png(&trailing), Err(IconError::BadImage));
    assert_eq!(extract(&single(trailing, 64)), Err(IconError::NoIcon));
}

#[test]
fn broken_pngs_are_ignored() {
    let base = png_of(64, gradient(64));
    // Truncated: no IEND.
    let truncated = base[..base.len() - 12].to_vec();
    assert_eq!(sanitize_png(&truncated), Err(IconError::BadImage));
    assert_eq!(extract(&single(truncated, 64)), Err(IconError::NoIcon));
    // Cut in the middle of a chunk.
    let cut = base[..base.len() - 30].to_vec();
    assert_eq!(sanitize_png(&cut), Err(IconError::BadImage));
    // Wrong CRC on the pixel data: the structure is fine, the decoder refuses it.
    let mut crc = base.clone();
    let idat_end: usize = chunks_of(&base)
        .iter()
        .take_while(|(kind, _)| kind != b"IEND")
        .map(|(_, bytes)| bytes.len())
        .sum::<usize>()
        + 8;
    crc[idat_end - 1] ^= 0xFF;
    assert!(sanitize_png(&crc).is_ok());
    assert_eq!(extract(&single(crc, 64)), Err(IconError::NoIcon));
    // No IDAT.
    let mut no_data = base[..8].to_vec();
    for (kind, bytes) in chunks_of(&base) {
        if &kind != b"IDAT" {
            no_data.extend_from_slice(&bytes);
        }
    }
    assert_eq!(sanitize_png(&no_data), Err(IconError::BadImage));
    assert_eq!(sanitize_png(b"not a png"), Err(IconError::BadImage));
}

#[test]
fn a_chunk_longer_than_the_data_is_refused() {
    let mut png = png_of(16, gradient(16));
    let at = 8 + 12 + 13; // length field of the chunk after IHDR
    png[at..at + 4].copy_from_slice(&u32::MAX.to_be_bytes());
    assert_eq!(sanitize_png(&png), Err(IconError::BadImage));
}

// ---- Embedded DIB ----

#[test]
fn a_32_bit_dib_with_alpha_keeps_its_pixels() {
    let pixel = |x: u32, y: u32| [x as u8 * 7, y as u8 * 5, 200, 100 + (x + y) as u8];
    let dib = Dib::bgra(32, pixel, Dib::opaque_mask(32)).bytes();
    let png = extract(&exe(&icons(&[(32, 32, 1)], &[(1, dib)]))).expect("icon");
    let (side, rgba) = pixels_of(&png);
    assert_eq!(side, 32);
    for y in 0..32_u32 {
        for x in 0..32_u32 {
            let at = ((y * 32 + x) * 4) as usize;
            assert_eq!(&rgba[at..at + 4], &pixel(x, y), "({x}, {y})");
        }
    }
}

#[test]
fn a_32_bit_dib_without_alpha_takes_it_from_the_and_mask() {
    let pixel = |x: u32, y: u32| [x as u8 * 8, y as u8 * 8, 90, 0];
    // Transparent on the left half, opaque on the right half.
    let mask = Dib::mask_of(32, |x, _| x < 16);
    let dib = Dib::bgra(32, pixel, mask).bytes();
    let png = extract(&exe(&icons(&[(32, 32, 1)], &[(1, dib)]))).expect("icon");
    let (side, rgba) = pixels_of(&png);
    assert_eq!(side, 32);
    for y in 0..32_u32 {
        for x in 0..32_u32 {
            let alpha = rgba[((y * 32 + x) * 4 + 3) as usize];
            assert_eq!(alpha, if x < 16 { 0 } else { 255 }, "({x}, {y})");
        }
    }
    let at = ((5 * 32 + 20) * 4) as usize;
    assert_eq!(&rgba[at..at + 3], &[20 * 8, 5 * 8, 90]);
    // The same image without its mask is not usable.
    let no_mask = Dib::bgra(32, pixel, Vec::new()).bytes();
    assert_eq!(
        extract(&exe(&icons(&[(32, 32, 1)], &[(1, no_mask)]))),
        Err(IconError::NoIcon)
    );
}

#[test]
fn an_8_bit_dib_with_a_full_palette_is_decoded() {
    let mut palette = Vec::new();
    for index in 0..256_u32 {
        palette.extend_from_slice(&[7, (255 - index) as u8, index as u8, 0]); // B, G, R, 0
    }
    let mut xor = Vec::new();
    for y in (0..16_u32).rev() {
        for x in 0..16_u32 {
            xor.push((y * 16 + x) as u8);
        }
    }
    let dib = Dib {
        width: 16,
        height: 32,
        planes: 1,
        bits: 8,
        compression: 0,
        colors_used: 0,
        palette,
        xor,
        mask: Dib::opaque_mask(16),
    };
    let png = extract(&exe(&icons(&[(16, 8, 1)], &[(1, dib.bytes())]))).expect("icon");
    let (side, rgba) = pixels_of(&png);
    assert_eq!(side, 16);
    let at = ((3 * 16 + 9) * 4) as usize;
    let index = (3 * 16 + 9) as u8;
    assert_eq!(&rgba[at..at + 4], &[index, 255 - index, 7, 255]);
}

#[test]
fn a_1_bit_dib_with_a_mask_has_transparent_pixels() {
    let side = 16_u32;
    let row = 4_usize; // 16 pixels = 2 bytes, padded to 4
    let mut xor = vec![0_u8; row * side as usize];
    for y in 0..side as usize {
        // First 8 pixels colour 1, last 8 colour 0.
        xor[y * row] = 0xFF;
    }
    let dib = Dib {
        width: 16,
        height: 32,
        planes: 1,
        bits: 1,
        compression: 0,
        colors_used: 2,
        palette: vec![0, 0, 255, 0, 255, 0, 0, 0], // colour 0 = red, colour 1 = blue (BGR0)
        xor,
        mask: Dib::mask_of(side, |_, y| y < 8),
    };
    let png = extract(&exe(&icons(&[(16, 1, 1)], &[(1, dib.bytes())]))).expect("icon");
    let (_, rgba) = pixels_of(&png);
    let pixel = |x: usize, y: usize| rgba[(y * 16 + x) * 4..(y * 16 + x) * 4 + 4].to_vec();
    assert_eq!(pixel(0, 12), vec![0, 0, 255, 255]);
    assert_eq!(pixel(12, 12), vec![255, 0, 0, 255]);
    assert_eq!(pixel(0, 2)[3], 0, "masked rows are transparent");
    assert_eq!(pixel(12, 2)[3], 0);
}

#[test]
fn a_24_bit_48_dib_is_kept_as_is() {
    let side = 48_u32;
    let mut xor = Vec::new();
    for y in (0..side).rev() {
        for x in 0..side {
            xor.extend_from_slice(&[11, y as u8 * 3, x as u8 * 3]); // B, G, R
        }
    }
    let dib = Dib {
        width: 48,
        height: 96,
        planes: 1,
        bits: 24,
        compression: 0,
        colors_used: 0,
        palette: Vec::new(),
        xor,
        mask: Dib::opaque_mask(side),
    };
    let png = extract(&exe(&icons(&[(48, 24, 1)], &[(1, dib.bytes())]))).expect("icon");
    let (out_side, rgba) = pixels_of(&png);
    assert_eq!(out_side, 48);
    let at = ((10 * 48 + 20) * 4) as usize;
    assert_eq!(&rgba[at..at + 4], &[60, 30, 11, 255]);
}

// ---- Choosing the image ----

#[test]
fn the_48_image_is_taken_when_there_is_one() {
    let colors = [
        (16, [255, 0, 0, 255]),
        (32, [0, 255, 0, 255]),
        (48, [0, 0, 255, 255]),
        (256, [255, 255, 255, 255]),
    ];
    let images: Vec<(u16, Vec<u8>)> = colors
        .iter()
        .enumerate()
        .map(|(n, (side, rgba))| (n as u16 + 1, solid_png(*side, *rgba)))
        .collect();
    let group: Vec<(u32, u16, u16)> = colors
        .iter()
        .enumerate()
        .map(|(n, (side, _))| (*side, 32, n as u16 + 1))
        .collect();
    let png = extract(&exe(&icons(&group, &images))).expect("icon");
    let (side, rgba) = pixels_of(&png);
    assert_eq!(side, 48);
    assert_eq!(rgba, pixels_of(&solid_png(48, [0, 0, 255, 255])).1);
}

#[test]
fn the_largest_small_image_is_taken_without_a_48() {
    let images = [
        (1_u16, solid_png(16, [255, 0, 0, 255])),
        (2, solid_png(32, [0, 255, 0, 255])),
    ];
    let png = extract(&exe(&icons(&[(16, 32, 1), (32, 32, 2)], &images))).expect("icon");
    let (side, rgba) = pixels_of(&png);
    assert_eq!(side, 32);
    assert_eq!(&rgba[..4], &[0, 255, 0, 255]);
}

#[test]
fn a_non_square_entry_alone_has_no_icon() {
    let mut group = group_bytes(&[(32, 32, 1)]);
    group[7] = 16; // height byte of the first entry
    let built = build_rsrc(
        VA,
        &[
            (3, vec![(1, solid_png(32, [1, 2, 3, 255]))]),
            (14, vec![(1, group)]),
        ],
    );
    assert_eq!(extract(&exe(&built)), Err(IconError::NoIcon));
}

#[test]
fn the_group_is_only_a_hint_and_the_image_tells_the_truth() {
    // The group says 32 but the image is 16 wide.
    let built = icons(&[(32, 32, 1)], &[(1, solid_png(16, [1, 2, 3, 255]))]);
    let png = extract(&exe(&built)).expect("icon");
    assert_eq!(pixels_of(&png).0, 16);
}

#[test]
fn a_corrupt_first_candidate_falls_back_to_the_next_one() {
    let images = [(1_u16, vec![9; 50]), (2, solid_png(256, [0, 200, 0, 255]))];
    let png = extract(&exe(&icons(&[(48, 32, 1), (256, 32, 2)], &images))).expect("icon");
    let (side, rgba) = pixels_of(&png);
    assert_eq!(side, 48);
    assert_eq!(&rgba[..4], &[0, 200, 0, 255]);
}

#[test]
fn at_most_three_candidates_are_tried() {
    let images = [
        (1_u16, vec![9; 50]),
        (2, vec![9; 60]),
        (3, vec![9; 70]),
        (4, solid_png(256, [0, 200, 0, 255])),
    ];
    let group = [(48, 32, 1), (64, 32, 2), (128, 32, 3), (256, 32, 4)];
    assert_eq!(
        extract(&exe(&icons(&group, &images))),
        Err(IconError::NoIcon)
    );
    // Same files, the valid one in third place: found.
    let images = [
        (1_u16, vec![9; 50]),
        (2, vec![9; 60]),
        (3, solid_png(128, [0, 200, 0, 255])),
    ];
    let group = [(48, 32, 1), (64, 32, 2), (128, 32, 3)];
    assert!(extract(&exe(&icons(&group, &images))).is_ok());
}

#[test]
fn candidates_are_ordered_and_capped() {
    let entry = |side: u32, bits: u16, id: u16| GroupEntry {
        side_w: side,
        side_h: side,
        bit_count: bits,
        id,
    };
    let group = [
        entry(16, 32, 1),
        entry(32, 32, 2),
        entry(48, 32, 3),
        entry(256, 32, 4),
    ];
    assert_eq!(choose_candidates(&group), vec![3, 4, 2]);
    assert_eq!(choose_candidates(&group[..2]), vec![2, 1]);
    // At equal side the deeper colour first; one id once; non-square dropped.
    let group = [
        entry(48, 8, 5),
        entry(48, 32, 6),
        entry(48, 24, 5),
        GroupEntry {
            side_w: 48,
            side_h: 32,
            bit_count: 32,
            id: 9,
        },
    ];
    assert_eq!(choose_candidates(&group), vec![6, 5]);
    assert!(choose_candidates(&[]).is_empty());
}

// ---- Forged or oversized resources ----

#[test]
fn a_giant_resource_directory_is_refused_before_any_read() {
    let built = icons(&[(32, 32, 1)], &[(1, solid_png(32, [1, 2, 3, 255]))]);
    let mut pe = TestPe::new(built.bytes);
    pe.declared_size = Some(1 << 30);
    pe.section_size = Some(1 << 30);
    assert_eq!(extract(&pe.bytes()), Err(IconError::TooLarge));
    // At the limit it is only a short file.
    let mut pe = TestPe::new(vec![0; 64]);
    pe.declared_size = Some(MAX_RSRC_BYTES);
    pe.section_size = Some(MAX_RSRC_BYTES);
    assert_eq!(extract(&pe.bytes()), Err(IconError::NoResource));
}

#[test]
fn a_section_outside_the_file_has_no_resource() {
    let built = icons(&[(32, 32, 1)], &[(1, solid_png(32, [1, 2, 3, 255]))]);
    let mut pe = TestPe::new(built.bytes);
    pe.header_raw_ptr = Some(0x10_0000);
    assert_eq!(extract(&pe.bytes()), Err(IconError::NoResource));
}

#[test]
fn an_oversized_image_resource_is_ignored() {
    let mut built = icons(&[(32, 32, 1)], &[(1, solid_png(32, [1, 2, 3, 255]))]);
    let at = built.data_entries[&(3, 1)];
    put32(&mut built.bytes, at + 4, MAX_IMAGE_BYTES + 1);
    assert_eq!(extract(&exe(&built)), Err(IconError::NoIcon));
}

#[test]
fn an_image_address_outside_the_section_is_ignored() {
    for address in [0_u32, VA - 1, VA + 0x00FF_FFFF, u32::MAX] {
        let mut built = icons(&[(32, 32, 1)], &[(1, solid_png(32, [1, 2, 3, 255]))]);
        let at = built.data_entries[&(3, 1)];
        put32(&mut built.bytes, at, address);
        assert_eq!(
            extract(&exe(&built)),
            Err(IconError::NoIcon),
            "{address:#x}"
        );
    }
    // The same for the group.
    let mut built = icons(&[(32, 32, 1)], &[(1, solid_png(32, [1, 2, 3, 255]))]);
    let at = built.data_entries[&(14, 1)];
    put32(&mut built.bytes, at, VA + 0x00FF_FFFF);
    assert_eq!(extract(&exe(&built)), Err(IconError::NoIcon));
    // And an image that runs past the end of the section.
    let mut built = icons(&[(32, 32, 1)], &[(1, solid_png(32, [1, 2, 3, 255]))]);
    let at = built.data_entries[&(3, 1)];
    put32(&mut built.bytes, at + 4, 1_000_000);
    assert_eq!(extract(&exe(&built)), Err(IconError::NoIcon));
}

#[test]
fn forged_png_headers_are_refused_before_decoding() {
    let mut huge = png_of(16, gradient(16));
    huge[16..20].copy_from_slice(&65_535_u32.to_be_bytes());
    huge[20..24].copy_from_slice(&65_535_u32.to_be_bytes());
    assert_eq!(check_dimensions(&huge), Err(IconError::BadImage));
    assert_eq!(extract(&single(huge, 16)), Err(IconError::NoIcon));
    let mut wide = png_of(16, gradient(16));
    wide[16..20].copy_from_slice(&32_u32.to_be_bytes());
    assert_eq!(check_dimensions(&wide), Err(IconError::BadImage));
    let mut sixteen_bit = png_of(16, gradient(16));
    sixteen_bit[24] = 16;
    assert_eq!(check_dimensions(&sixteen_bit), Err(IconError::BadImage));
    let mut zero = png_of(16, gradient(16));
    zero[16..24].fill(0);
    assert_eq!(check_dimensions(&zero), Err(IconError::BadImage));
    let fine = png_of(16, gradient(16));
    assert_eq!(check_dimensions(&fine), Ok((16, ImageKind::Png)));
    assert_eq!(check_dimensions(&[]), Err(IconError::BadImage));
}

fn good_dib() -> Dib {
    Dib::bgra(16, gradient(16), Dib::opaque_mask(16))
}

#[test]
fn forged_dib_headers_are_refused_before_decoding() {
    assert!(check_dimensions(&good_dib().bytes()).is_ok());
    let short_xor = good_dib().xor[..good_dib().xor.len() - 4].to_vec();
    let cases: Vec<(&str, Dib)> = vec![
        (
            "huge width",
            Dib {
                width: 100_000,
                height: 200_000,
                ..good_dib()
            },
        ),
        (
            "odd height",
            Dib {
                height: 33,
                ..good_dib()
            },
        ),
        (
            "height != 2 * width",
            Dib {
                height: 16,
                ..good_dib()
            },
        ),
        (
            "negative width",
            Dib {
                width: -16,
                height: -32,
                ..good_dib()
            },
        ),
        (
            "zero width",
            Dib {
                width: 0,
                height: 0,
                ..good_dib()
            },
        ),
        (
            "16 bits",
            Dib {
                bits: 16,
                ..good_dib()
            },
        ),
        (
            "compressed",
            Dib {
                compression: 1,
                ..good_dib()
            },
        ),
        (
            "two planes",
            Dib {
                planes: 2,
                ..good_dib()
            },
        ),
        (
            "short pixels",
            Dib {
                xor: vec![0; 10],
                mask: Vec::new(),
                ..good_dib()
            },
        ),
        (
            "32-bit tail cut",
            Dib {
                xor: short_xor,
                mask: Vec::new(),
                ..good_dib()
            },
        ),
    ];
    for (name, dib) in cases {
        assert_eq!(
            check_dimensions(&dib.bytes()),
            Err(IconError::BadImage),
            "{name}"
        );
    }
    let mut wrong_header = good_dib().bytes();
    wrong_header[0] = 124;
    assert_eq!(check_dimensions(&wrong_header), Err(IconError::BadImage));
    // A 24-bit image needs its mask.
    let rows = (16_u32 * 24).div_ceil(32) as usize * 4 * 16;
    let no_mask = Dib {
        bits: 24,
        xor: vec![0; rows],
        mask: Vec::new(),
        ..good_dib()
    };
    assert_eq!(check_dimensions(&no_mask.bytes()), Err(IconError::BadImage));
    let with_mask = Dib {
        mask: Dib::opaque_mask(16),
        ..no_mask
    };
    assert!(check_dimensions(&with_mask.bytes()).is_ok());
    assert_eq!(check_dimensions(&[0; 10]), Err(IconError::BadImage));
}

/// 8-bit DIB declaring 2 palette entries (`biClrUsed` = 2) with a pixel pointing at index 200.
fn reduced_palette_dib() -> Dib {
    let mut xor = vec![0_u8; 16 * 16];
    xor[0] = 200;
    Dib {
        width: 16,
        height: 32,
        planes: 1,
        bits: 8,
        compression: 0,
        colors_used: 2,
        palette: vec![0; 8],
        xor,
        mask: Dib::opaque_mask(16),
    }
}

#[test]
fn a_reduced_palette_is_refused_by_the_dimension_check() {
    let dib = reduced_palette_dib().bytes();
    assert_eq!(check_dimensions(&dib), Err(IconError::BadImage));
    assert_eq!(
        extract(&exe(&icons(&[(16, 8, 1)], &[(1, dib)]))),
        Err(IconError::NoIcon)
    );
    for used in [0, 256] {
        let ok = Dib {
            colors_used: used,
            palette: vec![0; 1024],
            ..reduced_palette_dib()
        };
        assert!(check_dimensions(&ok.bytes()).is_ok(), "{used}");
    }
    let one_bit_reduced = Dib {
        bits: 1,
        colors_used: 1,
        ..reduced_palette_dib()
    };
    assert_eq!(
        check_dimensions(&one_bit_reduced.bytes()),
        Err(IconError::BadImage)
    );
}

/// Bypasses `check_dimensions`: the decoder of `ico` panics on this image (reduced palette, index
/// out of range); the panic is caught and the candidate is simply refused.
#[test]
fn a_panic_of_the_decoder_is_caught() {
    let dib = reduced_palette_dib().bytes();
    // Precondition: `ico` itself panics on this image (if it ever returns an error instead, this
    // test would cover nothing and must be rebuilt).
    let mut file = vec![0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 8, 0];
    file.extend_from_slice(&(dib.len() as u32).to_le_bytes());
    file.extend_from_slice(&22_u32.to_le_bytes());
    file.extend_from_slice(&dib);
    let raw = std::panic::catch_unwind(|| {
        ico::IconDir::read(Cursor::new(&file)).map(|dir| dir.entries()[0].decode())
    });
    assert!(raw.is_err(), "ico no longer panics on the reduced palette");
    let kind = ImageKind::Dib {
        bit_count: 8,
        mask_offset: None,
    };
    assert_eq!(decode_wrapped(16, &kind, &dib), Err(IconError::BadImage));
}

// ---- Resource tree attacks ----

fn raw_directory(entries: &[(u32, u32)]) -> Vec<u8> {
    let mut out = Vec::new();
    directory(&mut out, entries);
    out
}

#[test]
fn a_self_referencing_table_is_refused_without_looping() {
    // Root: one entry, id 14 (icon group), a table at offset 0 (the root itself).
    let rsrc = raw_directory(&[(14, TABLE)]);
    assert_eq!(extract(&TestPe::new(rsrc).bytes()), Err(IconError::NoIcon));
    // Root -> group table -> table that points back at the root.
    let mut rsrc = raw_directory(&[(14, TABLE | 24)]);
    rsrc.extend_from_slice(&raw_directory(&[(1, TABLE)]));
    assert_eq!(extract(&TestPe::new(rsrc).bytes()), Err(IconError::NoIcon));
}

#[test]
fn a_table_of_ten_thousand_entries_is_refused() {
    let entries: Vec<(u32, u32)> = (0..10_000_u32).map(|n| (1000 + n, TABLE)).collect();
    let rsrc = raw_directory(&entries);
    assert_eq!(extract(&TestPe::new(rsrc).bytes()), Err(IconError::NoIcon));
    // A giant icon table after a real group: the budget stops the search.
    let mut icon_table: Vec<(u32, u32)> = (0..5_000_u32).map(|n| (100 + n, TABLE)).collect();
    icon_table.push((1, TABLE));
    let mut rsrc = raw_directory(&[(3, TABLE | 24), (14, TABLE)]);
    rsrc.extend_from_slice(&raw_directory(&icon_table));
    assert_eq!(extract(&TestPe::new(rsrc).bytes()), Err(IconError::NoIcon));
}

#[test]
fn bad_icon_groups_have_no_icon() {
    let png = solid_png(32, [1, 2, 3, 255]);
    let with_group = |group: Vec<u8>| {
        exe(&build_rsrc(
            VA,
            &[(3, vec![(1, png.clone())]), (14, vec![(1, group)])],
        ))
    };
    assert_eq!(
        extract(&with_group(vec![0, 0, 1, 0, 0, 0])),
        Err(IconError::NoIcon),
        "zero entries"
    );
    let mut many = vec![0, 0, 1, 0];
    many.extend_from_slice(&65_535_u16.to_le_bytes());
    many.extend_from_slice(&[0; 28]);
    assert_eq!(
        extract(&with_group(many)),
        Err(IconError::NoIcon),
        "65535 entries, short data"
    );
    assert_eq!(
        extract(&with_group(vec![0, 0, 2, 0, 1, 0])),
        Err(IconError::NoIcon),
        "cursor type"
    );
    assert_eq!(
        extract(&with_group(vec![1, 0, 1, 0, 1, 0])),
        Err(IconError::NoIcon),
        "reserved"
    );
    assert_eq!(
        extract(&with_group(vec![0, 0, 1])),
        Err(IconError::NoIcon),
        "short header"
    );
    let mut truncated = group_bytes(&[(32, 32, 1)]);
    truncated.truncate(10);
    assert_eq!(
        extract(&with_group(truncated)),
        Err(IconError::NoIcon),
        "short entry"
    );
    assert!(parse_group(&group_bytes(&[(32, 32, 1)])).is_ok());
    assert_eq!(
        parse_group(&group_bytes(&[(0, 8, 1)])).expect("group")[0].side_w,
        256
    );
}

#[test]
fn an_icon_cited_by_the_group_but_absent_is_ignored() {
    let built = build_rsrc(
        VA,
        &[
            (3, vec![(9, solid_png(32, [1, 2, 3, 255]))]),
            (14, vec![(1, group_bytes(&[(32, 32, 1)]))]),
        ],
    );
    assert_eq!(extract(&exe(&built)), Err(IconError::NoIcon));
}

#[test]
fn a_fully_transparent_image_is_ignored() {
    assert_eq!(
        extract(&single(solid_png(32, [10, 20, 30, 0]), 32)),
        Err(IconError::NoIcon)
    );
    let dib = Dib::bgra(32, |_, _| [1, 2, 3, 0], Dib::mask_of(32, |_, _| true)).bytes();
    assert_eq!(
        extract(&exe(&icons(&[(32, 32, 1)], &[(1, dib)]))),
        Err(IconError::NoIcon)
    );
}

// ---- Pure functions ----

#[test]
fn downscaling_a_flat_image_keeps_it_flat() {
    let flat = [10, 20, 30, 255].repeat(96 * 96);
    let out = downscale(&flat, 96, 48);
    assert_eq!(out.len(), 48 * 48 * 4);
    assert!(out.chunks_exact(4).all(|p| p == [10, 20, 30, 255]));
    let translucent = [200, 100, 50, 128].repeat(100 * 100);
    assert!(downscale(&translucent, 100, 48)
        .chunks_exact(4)
        .all(|p| p == [200, 100, 50, 128]));
}

#[test]
fn halving_averages_each_2x2_block_exactly() {
    let side = 96_usize;
    let pixel = |x: usize, y: usize| [(x * 2) as u8, (y * 2) as u8, ((x + y) % 256) as u8, 255];
    let mut rgba = Vec::new();
    for y in 0..side {
        for x in 0..side {
            rgba.extend_from_slice(&pixel(x, y));
        }
    }
    let out = downscale(&rgba, 96, 48);
    for dy in 0..48 {
        for dx in 0..48 {
            for channel in 0..3 {
                let sum: u32 = [(0, 0), (1, 0), (0, 1), (1, 1)]
                    .iter()
                    .map(|(ox, oy)| u32::from(pixel(dx * 2 + ox, dy * 2 + oy)[channel]))
                    .sum();
                let expected = ((2 * sum + 4) / 8) as u8; // round to the nearest
                assert_eq!(
                    out[(dy * 48 + dx) * 4 + channel],
                    expected,
                    "({dx}, {dy}) {channel}"
                );
            }
            assert_eq!(out[(dy * 48 + dx) * 4 + 3], 255);
        }
    }
}

#[test]
fn a_transparent_neighbour_does_not_darken_the_colour() {
    // Transparent red columns next to opaque blue ones: no dark or red fringe.
    let mut rgba = Vec::new();
    for _y in 0..96 {
        for x in 0..96 {
            rgba.extend_from_slice(if x % 2 == 0 {
                &[255, 0, 0, 0]
            } else {
                &[0, 0, 255, 255]
            });
        }
    }
    let out = downscale(&rgba, 96, 48);
    for pixel in out.chunks_exact(4) {
        assert_eq!(&pixel[..3], &[0, 0, 255]);
        assert_eq!(pixel[3], 128, "half the area is opaque");
    }
}

#[test]
fn a_fractional_scale_covers_every_source_pixel() {
    let flat = [1, 2, 3, 255].repeat(100 * 100);
    assert!(downscale(&flat, 100, 48)
        .chunks_exact(4)
        .all(|p| p == [1, 2, 3, 255]));
    assert_eq!(downscale(&flat, 100, 100), flat);
    assert_eq!(downscale(&flat, 100, 200), flat);
}

#[test]
fn a_noisy_image_that_does_not_fit_is_refused() {
    let mut state = 12345_u32;
    let mut noise = Vec::new();
    for _ in 0..48 * 48 * 4 {
        state = state.wrapping_mul(1_103_515_245).wrapping_add(12_345);
        noise.push((state >> 16) as u8);
    }
    assert_eq!(encode_png(noise.clone(), 48, 100), Err(IconError::BadImage));
    let png = encode_png(noise, 48, MAX_PNG_BYTES).expect("fits under 16 KiB");
    assert!(png.len() <= MAX_PNG_BYTES);
    // A wrong length never reaches `ico` (it would panic).
    assert_eq!(
        encode_png(vec![0; 10], 48, MAX_PNG_BYTES),
        Err(IconError::BadImage)
    );
    assert_eq!(
        encode_png(Vec::new(), 0, MAX_PNG_BYTES),
        Err(IconError::BadImage)
    );
}

#[test]
fn the_and_mask_rows_run_from_bottom_to_top() {
    // 2 x 2: one mask row of 4 bytes per image row, bottom row first.
    let mut mask = Vec::new();
    mask.extend_from_slice(&[0b0100_0000, 0, 0, 0]); // bottom row (y = 1): second pixel masked
    mask.extend_from_slice(&[0b1000_0000, 0, 0, 0]); // top row (y = 0): first pixel masked
    let mut rgba = [1, 2, 3, 0].repeat(4);
    apply_and_mask(&mut rgba, 2, &mask, 0);
    let alpha: Vec<u8> = rgba.chunks_exact(4).map(|p| p[3]).collect();
    assert_eq!(alpha, vec![0, 255, 255, 0]);
    // Offset into a larger buffer; missing mask bytes are transparent.
    let mut padded = vec![9, 9, 9];
    padded.extend_from_slice(&mask);
    let mut again = [1, 2, 3, 0].repeat(4);
    apply_and_mask(&mut again, 2, &padded, 3);
    assert_eq!(again, rgba);
    let mut short = [1, 2, 3, 255].repeat(4);
    apply_and_mask(&mut short, 2, &[], 0);
    assert!(short.chunks_exact(4).all(|p| p[3] == 0));
}

// ---- The real extractor on files, and on real executables ----

#[test]
fn the_extractor_reads_a_file_and_gives_nothing_on_failure() {
    let dir = tempfile::TempDir::new().expect("dir");
    let good = dir.path().join("good.exe");
    std::fs::write(&good, single(png_of(256, gradient(256)), 256)).expect("write");
    let png = PeIconExtractor.extract(&good).expect("icon");
    assert_eq!(assert_valid_icon(&png), 48);
    let text = dir.path().join("text.exe");
    std::fs::write(&text, b"not an executable").expect("write");
    assert_eq!(PeIconExtractor.extract(&text), None);
    assert_eq!(
        PeIconExtractor.extract(&dir.path().join("absent.exe")),
        None
    );
}

fn collect_exes(dir: &Path, depth: u32, limit: usize, out: &mut Vec<PathBuf>) {
    if out.len() >= limit {
        return;
    }
    let Ok(read) = std::fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<PathBuf> = read.filter_map(|e| e.ok().map(|e| e.path())).collect();
    entries.sort();
    for path in &entries {
        if out.len() >= limit {
            return;
        }
        if path.is_file()
            && path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe"))
        {
            out.push(path.clone());
        }
    }
    if depth == 0 {
        return;
    }
    for path in &entries {
        if path.is_dir() {
            collect_exes(path, depth - 1, limit, out);
        }
    }
}

/// F19 against real files: the first 100 `.exe` of System32 and up to 200 of Program Files. The
/// extractor is called directly (no `spawn_blocking`): every call gives nothing or a valid PNG,
/// and at least one icon is found in total.
#[cfg(windows)]
#[test]
fn real_executables_yield_icons() {
    let roots = [
        (r"C:\Windows\System32", 100_usize),
        (r"C:\Program Files", 200),
    ];
    let existing: Vec<_> = roots
        .iter()
        .filter(|(dir, _)| Path::new(dir).is_dir())
        .collect();
    if existing.is_empty() {
        println!("no system folder to scan: test skipped");
        return;
    }
    let (mut found, mut scanned) = (0_usize, 0_usize);
    for (dir, limit) in existing {
        let mut files = Vec::new();
        collect_exes(Path::new(dir), 4, *limit, &mut files);
        for file in files {
            let started = std::time::Instant::now();
            let icon = PeIconExtractor.extract(&file);
            assert!(
                started.elapsed() < std::time::Duration::from_secs(10),
                "{} took too long",
                file.display()
            );
            scanned += 1;
            match icon {
                Some(png) => {
                    assert_valid_icon(&png);
                    found += 1;
                    println!("icon    {}", file.display());
                }
                None => println!("no icon {}", file.display()),
            }
        }
    }
    println!("scanned {scanned} executables, {found} icons");
    assert!(
        found >= 1,
        "no icon found among {scanned} real executables: the reader is wrong"
    );
}

#[test]
fn the_limits_match_the_spec() {
    assert_eq!(ICON_TIMEOUT, std::time::Duration::from_secs(2));
    assert_eq!(MAX_PNG_BYTES, 16_384);
    assert_eq!(ICON_SIDE, 48);
}
