//! Icon of a program, read from its executable (spec app-launchers §5.6, A13). Pure Rust, bounded
//! reads, no `unsafe`: the PE headers and resource tree are read with `object`, the image is
//! decoded with `ico` and re-encoded as a small PNG. The WebView only ever receives the PNG that
//! this module produced. This is the only production file that uses `object` and `ico`.
//!
//! Every size is checked BEFORE the allocation or the decoder call it protects; every decode is
//! under `catch_unwind`; at most `MAX_CANDIDATES` images are tried. Any failure is an `IconError`
//! that the callers turn into « no icon » (the initial badge).

use ico::{IconDir, IconImage};
use object::pe::{
    ImageDosHeader, ImageNtHeaders32, ImageNtHeaders64, ImageResourceDataEntry,
    IMAGE_DIRECTORY_ENTRY_RESOURCE,
};
use object::read::pe::{
    ImageNtHeaders, ResourceDirectory, ResourceDirectoryEntryData, ResourceDirectoryTable,
    ResourceNameOrId,
};
use object::{FileKind, LittleEndian as LE};
use std::io::{Cursor, Read, Seek, SeekFrom};
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::time::Duration;

pub const ICON_SIDE: u32 = 48;
pub const MAX_ICON_SIDE: u32 = 256;
pub const MAX_HEADER_BYTES: usize = 64 * 1024;
pub const MAX_RSRC_BYTES: u32 = 16 * 1024 * 1024;
pub const MAX_GROUP_BYTES: u32 = 6 + 14 * 256;
pub const MAX_IMAGE_BYTES: u32 = 1024 * 1024;
pub const MAX_PNG_CHUNKS: usize = 1024;
pub const MAX_CANDIDATES: usize = 3;
pub const MAX_ENTRIES_SCANNED: usize = 4096;
pub const MAX_PNG_BYTES: usize = 16 * 1024;
pub const ICON_TIMEOUT: Duration = Duration::from_secs(2);

const RT_ICON: u16 = 3;
const RT_GROUP_ICON: u16 = 14;
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
const DIB_HEADER_LEN: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum IconError {
    Io,
    NotPe,
    NoResource,
    TooLarge,
    NoIcon,
    BadImage,
}

/// One entry of a `GRPICONDIR` (F19). The sizes are only a hint: the image tells the truth.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct GroupEntry {
    pub side_w: u32,
    pub side_h: u32,
    pub bit_count: u16,
    pub id: u16,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ImageKind {
    Png,
    Dib {
        bit_count: u16,
        /// Offset of the complete AND mask in the image, when it is there.
        mask_offset: Option<usize>,
    },
}

/// Gives the icon of a program as a PNG, or nothing.
pub trait IconExtractor: Send + Sync {
    fn extract(&self, exe: &Path) -> Option<Vec<u8>>;
}

/// Reads the icon from the executable itself.
pub struct PeIconExtractor;

impl IconExtractor for PeIconExtractor {
    fn extract(&self, exe: &Path) -> Option<Vec<u8>> {
        let mut file = std::fs::File::open(exe).ok()?;
        let len = file.metadata().ok()?.len();
        match extract_png(&mut file, len) {
            Ok(png) => Some(png),
            Err(error) => {
                // Kind only: never the path nor any byte of the file.
                #[cfg(debug_assertions)]
                eprintln!("apps: no icon ({error:?})");
                let _ = error;
                None
            }
        }
    }
}

// ---- Small readers (no indexing) ----

fn read_u16(bytes: &[u8], at: usize) -> Option<u16> {
    Some(u16::from_le_bytes(
        bytes.get(at..at.checked_add(2)?)?.try_into().ok()?,
    ))
}

fn read_u32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_le_bytes(
        bytes.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}

fn read_be32(bytes: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(
        bytes.get(at..at.checked_add(4)?)?.try_into().ok()?,
    ))
}

// ---- Locating and reading the resource section ----

/// Where the resource directory lives, from the headers only.
struct Location {
    /// Virtual address of the resource directory.
    va: u32,
    /// Declared size of the directory.
    declared: u32,
    /// File offset of the directory.
    offset: u32,
    /// Bytes from there to the end of the section.
    available: u32,
}

fn locate<Pe: ImageNtHeaders>(head: &[u8]) -> Result<Location, IconError> {
    let dos = ImageDosHeader::parse(head).map_err(|_| IconError::NotPe)?;
    let mut offset = u64::from(dos.nt_headers_offset());
    let (nt, directories) = Pe::parse(head, &mut offset).map_err(|_| IconError::NotPe)?;
    let sections = nt.sections(head, offset).map_err(|_| IconError::NotPe)?;
    let directory = directories
        .get(IMAGE_DIRECTORY_ENTRY_RESOURCE)
        .ok_or(IconError::NoResource)?;
    let (va, declared) = (directory.virtual_address.get(LE), directory.size.get(LE));
    if va == 0 || declared == 0 {
        return Err(IconError::NoResource);
    }
    let (offset, available) = sections.pe_file_range_at(va).ok_or(IconError::NoResource)?;
    Ok(Location {
        va,
        declared,
        offset,
        available,
    })
}

fn read_head<R: Read + Seek>(file: &mut R, file_len: u64) -> Result<Vec<u8>, IconError> {
    file.seek(SeekFrom::Start(0)).map_err(|_| IconError::Io)?;
    let wanted = file_len.min(MAX_HEADER_BYTES as u64);
    let mut head = Vec::new();
    file.by_ref()
        .take(wanted)
        .read_to_end(&mut head)
        .map_err(|_| IconError::Io)?;
    Ok(head)
}

fn read_resources<R: Read + Seek>(
    file: &mut R,
    file_len: u64,
    location: &Location,
) -> Result<Vec<u8>, IconError> {
    let size = location.declared.min(location.available);
    if size > MAX_RSRC_BYTES {
        return Err(IconError::TooLarge);
    }
    if u64::from(location.offset) + u64::from(size) > file_len {
        return Err(IconError::NoResource);
    }
    file.seek(SeekFrom::Start(u64::from(location.offset)))
        .map_err(|_| IconError::Io)?;
    let mut resources = vec![0_u8; size as usize];
    file.read_exact(&mut resources).map_err(|_| IconError::Io)?;
    Ok(resources)
}

/// The resource tree, walked by a fixed three-level descent with a global entry budget.
struct Resources<'a> {
    data: &'a [u8],
    /// Virtual address of `data[0]`.
    base_va: u32,
    scanned: usize,
}

impl<'a> Resources<'a> {
    fn directory(&self) -> ResourceDirectory<'a> {
        ResourceDirectory::new(self.data)
    }

    fn root(&self) -> Result<ResourceDirectoryTable<'a>, IconError> {
        self.directory().root().map_err(|_| IconError::NoIcon)
    }

    fn spend(&mut self) -> Result<(), IconError> {
        self.scanned += 1;
        if self.scanned > MAX_ENTRIES_SCANNED {
            Err(IconError::NoIcon)
        } else {
            Ok(())
        }
    }

    /// The sub-table of the entry whose id is `id`.
    fn table_with_id(
        &mut self,
        table: &ResourceDirectoryTable<'a>,
        id: u16,
    ) -> Result<ResourceDirectoryTable<'a>, IconError> {
        for entry in table.entries {
            self.spend()?;
            if matches!(entry.name_or_id(), ResourceNameOrId::Id(found) if found == id) {
                return self.as_table(entry.data(self.directory()));
            }
        }
        Err(IconError::NoIcon)
    }

    /// The sub-table of the first entry.
    fn first_table(
        &mut self,
        table: &ResourceDirectoryTable<'a>,
    ) -> Result<ResourceDirectoryTable<'a>, IconError> {
        self.spend()?;
        let entry = table.entries.first().ok_or(IconError::NoIcon)?;
        self.as_table(entry.data(self.directory()))
    }

    /// The data entry of the first (language) entry.
    fn first_data(
        &mut self,
        table: &ResourceDirectoryTable<'a>,
    ) -> Result<&'a ImageResourceDataEntry, IconError> {
        self.spend()?;
        let entry = table.entries.first().ok_or(IconError::NoIcon)?;
        match entry.data(self.directory()) {
            Ok(ResourceDirectoryEntryData::Data(data)) => Ok(data),
            _ => Err(IconError::NoIcon),
        }
    }

    fn as_table(
        &self,
        data: object::read::Result<ResourceDirectoryEntryData<'a>>,
    ) -> Result<ResourceDirectoryTable<'a>, IconError> {
        match data {
            Ok(ResourceDirectoryEntryData::Table(table)) => Ok(table),
            _ => Err(IconError::NoIcon),
        }
    }

    /// The bytes of a data entry, inside the section and under `max`.
    fn bytes(&self, entry: &ImageResourceDataEntry, max: u32) -> Result<&'a [u8], IconError> {
        let relative = entry
            .offset_to_data
            .get(LE)
            .checked_sub(self.base_va)
            .ok_or(IconError::NoIcon)?;
        let size = entry.size.get(LE);
        if size > max {
            return Err(IconError::NoIcon);
        }
        let start = relative as usize;
        let end = start.checked_add(size as usize).ok_or(IconError::NoIcon)?;
        self.data.get(start..end).ok_or(IconError::NoIcon)
    }

    /// First `RT_GROUP_ICON` of the directory (S9).
    fn group(&mut self) -> Result<&'a [u8], IconError> {
        let root = self.root()?;
        let groups = self.table_with_id(&root, RT_GROUP_ICON)?;
        let first = self.first_table(&groups)?;
        let entry = self.first_data(&first)?;
        self.bytes(entry, MAX_GROUP_BYTES)
    }

    /// The `RT_ICON` image of this id.
    fn image(&mut self, id: u16) -> Result<&'a [u8], IconError> {
        let root = self.root()?;
        let icons = self.table_with_id(&root, RT_ICON)?;
        let named = self.table_with_id(&icons, id)?;
        let entry = self.first_data(&named)?;
        self.bytes(entry, MAX_IMAGE_BYTES)
    }
}

// ---- Entry point ----

/// The icon of a PE file as a PNG of at most 48 px and 16 KiB. `file_len` is the length the
/// caller measured; nothing is allocated before it is compared with the declared sizes.
pub(crate) fn extract_png<R: Read + Seek>(
    file: &mut R,
    file_len: u64,
) -> Result<Vec<u8>, IconError> {
    let head = read_head(file, file_len)?;
    let location = match FileKind::parse(head.as_slice()) {
        Ok(FileKind::Pe32) => locate::<ImageNtHeaders32>(&head)?,
        Ok(FileKind::Pe64) => locate::<ImageNtHeaders64>(&head)?,
        _ => return Err(IconError::NotPe),
    };
    let resources = read_resources(file, file_len, &location)?;
    let mut tree = Resources {
        data: &resources,
        base_va: location.va,
        scanned: 0,
    };
    let entries = parse_group(tree.group()?)?;
    for id in choose_candidates(&entries) {
        let decoded = tree.image(id).and_then(decode_image);
        if let Ok(png) = decoded {
            return Ok(png);
        }
    }
    Err(IconError::NoIcon)
}

/// `GRPICONDIR`: reserved 0, type 1, 1 to 256 entries of 14 bytes.
pub(crate) fn parse_group(bytes: &[u8]) -> Result<Vec<GroupEntry>, IconError> {
    let (reserved, kind, count) = (read_u16(bytes, 0), read_u16(bytes, 2), read_u16(bytes, 4));
    let (Some(0), Some(1), Some(count)) = (reserved, kind, count) else {
        return Err(IconError::NoIcon);
    };
    let count = usize::from(count);
    if !(1..=256).contains(&count) || bytes.len() < 6 + 14 * count {
        return Err(IconError::NoIcon);
    }
    let side = |byte: u8| if byte == 0 { 256 } else { u32::from(byte) };
    let mut entries = Vec::with_capacity(count);
    for index in 0..count {
        let at = 6 + 14 * index;
        let (Some(width), Some(height)) = (bytes.get(at), bytes.get(at + 1)) else {
            return Err(IconError::NoIcon);
        };
        let (Some(bit_count), Some(id)) = (read_u16(bytes, at + 6), read_u16(bytes, at + 12))
        else {
            return Err(IconError::NoIcon);
        };
        entries.push(GroupEntry {
            side_w: side(*width),
            side_h: side(*height),
            bit_count,
            id,
        });
    }
    Ok(entries)
}

/// Square entries only; sides ≥ 48 from the smallest up, then sides < 48 from the largest down;
/// at equal side the deeper colour first; one id once; `MAX_CANDIDATES` at most.
pub(crate) fn choose_candidates(entries: &[GroupEntry]) -> Vec<u16> {
    let mut square: Vec<GroupEntry> = entries
        .iter()
        .copied()
        .filter(|e| e.side_w == e.side_h)
        .collect();
    square.sort_by_key(|e| {
        let side = i64::from(e.side_w);
        if e.side_w >= ICON_SIDE {
            (0_u8, side, -i64::from(e.bit_count))
        } else {
            (1_u8, -side, -i64::from(e.bit_count))
        }
    });
    let mut ids: Vec<u16> = Vec::new();
    for entry in square {
        if !ids.contains(&entry.id) {
            ids.push(entry.id);
        }
    }
    ids.truncate(MAX_CANDIDATES);
    ids
}

// ---- One image: dimension checks, then decoding ----

/// Steps 8 to 11 on one `RT_ICON` payload.
pub(crate) fn decode_image(image: &[u8]) -> Result<Vec<u8>, IconError> {
    let (side, kind) = check_dimensions(image)?;
    let sanitized;
    let payload: &[u8] = match kind {
        ImageKind::Png => {
            sanitized = sanitize_png(image)?;
            &sanitized
        }
        ImageKind::Dib { .. } => image,
    };
    let mut rgba = decode_wrapped(side, &kind, payload)?;
    if is_transparent(&rgba) {
        // Old icons without alpha channel: the AND mask tells what is opaque (32-bit DIB only).
        match kind {
            ImageKind::Dib {
                bit_count: 32,
                mask_offset: Some(mask_offset),
            } => apply_and_mask(&mut rgba, side, payload, mask_offset),
            _ => return Err(IconError::BadImage),
        }
        if is_transparent(&rgba) {
            return Err(IconError::BadImage);
        }
    }
    if side > ICON_SIDE {
        rgba = downscale(&rgba, side, ICON_SIDE);
    }
    encode_png(rgba, side.min(ICON_SIDE), MAX_PNG_BYTES)
}

fn is_transparent(rgba: &[u8]) -> bool {
    rgba.as_chunks::<4>().0.iter().all(|pixel| pixel[3] == 0)
}

/// Checks the dimensions, palette and layout of an image BEFORE any decoder sees it (the defects
/// of `ico` described in F13 and F22). Returns the side and the kind of image.
pub(crate) fn check_dimensions(image: &[u8]) -> Result<(u32, ImageKind), IconError> {
    if image.starts_with(&PNG_SIGNATURE) {
        check_png(image)
    } else {
        check_dib(image)
    }
}

fn check_png(image: &[u8]) -> Result<(u32, ImageKind), IconError> {
    let header = (
        read_be32(image, 8),
        image.get(12..16),
        read_be32(image, 16),
        read_be32(image, 20),
        image.get(24),
    );
    let (Some(13), Some(b"IHDR"), Some(width), Some(height), Some(8)) = header else {
        return Err(IconError::BadImage);
    };
    if width != height || !(1..=MAX_ICON_SIDE).contains(&width) {
        return Err(IconError::BadImage);
    }
    Ok((width, ImageKind::Png))
}

fn check_dib(image: &[u8]) -> Result<(u32, ImageKind), IconError> {
    let bad = IconError::BadImage;
    if read_u32(image, 0).ok_or(bad)? as usize != DIB_HEADER_LEN {
        return Err(bad);
    }
    let width = i64::from(read_u32(image, 4).ok_or(bad)? as i32);
    let height = i64::from(read_u32(image, 8).ok_or(bad)? as i32);
    if !(1..=i64::from(MAX_ICON_SIDE)).contains(&width) || height != 2 * width {
        return Err(bad);
    }
    let planes = read_u16(image, 12).ok_or(bad)?;
    let bits = read_u16(image, 14).ok_or(bad)?;
    let compression = read_u32(image, 16).ok_or(bad)?;
    let colors_used = read_u32(image, 32).ok_or(bad)?;
    if planes != 1 || compression != 0 || !matches!(bits, 1 | 4 | 8 | 24 | 32) {
        return Err(bad);
    }
    let palette = if bits <= 8 {
        let colors = 1_u32 << bits;
        // A reduced palette makes `ico` index out of bounds (it panics): only 0 or the full one.
        if colors_used != 0 && colors_used != colors {
            return Err(bad);
        }
        u64::from(colors) * 4
    } else {
        0
    };
    let width = width as u64;
    let xor_row = (width * u64::from(bits)).div_ceil(32) * 4;
    let mask_row = width.div_ceil(32) * 4;
    let xor_end = (DIB_HEADER_LEN as u64)
        .checked_add(palette)
        .and_then(|v| v.checked_add(xor_row * width))
        .ok_or(bad)?;
    let mask_end = xor_end.checked_add(mask_row * width).ok_or(bad)?;
    let len = image.len() as u64;
    let has_mask = len >= mask_end;
    // A 32-bit image may go without mask; every other depth needs it (`ico` reads it).
    if len < xor_end || (bits != 32 && !has_mask) {
        return Err(bad);
    }
    Ok((
        width as u32,
        ImageKind::Dib {
            bit_count: bits,
            mask_offset: has_mask.then_some(xor_end as usize),
        },
    ))
}

fn is_critical(kind: &[u8]) -> bool {
    kind.first().is_some_and(u8::is_ascii_uppercase)
}

/// Rebuilds a minimal PNG: only the chunks the decoder needs and the uncompressed ancillary ones
/// of known length survive (`iCCP`, `zTXt`, `iTXt`, `tEXt`, `eXIf`, `acTL`… are dropped, so no
/// compressed side block reaches the decoder, F22). An unknown critical chunk, a missing `IDAT`
/// or `IEND`, a truncated chunk or bytes after `IEND` are refused.
pub(crate) fn sanitize_png(image: &[u8]) -> Result<Vec<u8>, IconError> {
    let bad = IconError::BadImage;
    let mut rest = image.strip_prefix(&PNG_SIGNATURE).ok_or(bad)?;
    let mut out = Vec::with_capacity(image.len());
    out.extend_from_slice(&PNG_SIGNATURE);
    let (mut first, mut has_data, mut ended) = (true, false, false);
    for _ in 0..MAX_PNG_CHUNKS {
        if rest.is_empty() {
            break;
        }
        let length = read_be32(rest, 0).ok_or(bad)? as usize;
        let total = length.checked_add(12).ok_or(bad)?;
        let chunk = rest.get(..total).ok_or(bad)?;
        let kind = chunk.get(4..8).ok_or(bad)?;
        if !kind.iter().all(u8::is_ascii_alphabetic) {
            return Err(bad);
        }
        if first && (kind != b"IHDR" || length != 13) {
            return Err(bad);
        }
        first = false;
        let keep = match kind {
            b"IHDR" | b"PLTE" | b"tRNS" | b"IDAT" | b"IEND" => true,
            b"sRGB" => length == 1,
            b"gAMA" => length == 4,
            b"pHYs" => length == 9,
            other if is_critical(other) => return Err(bad),
            _ => false,
        };
        if keep {
            out.extend_from_slice(chunk);
        }
        has_data |= kind == b"IDAT";
        rest = rest.get(total..).ok_or(bad)?;
        if kind == b"IEND" {
            ended = true;
            break;
        }
    }
    if !ended || !has_data || !rest.is_empty() {
        return Err(bad);
    }
    Ok(out)
}

/// Wraps the image in a one-entry `.ico` in memory and decodes it with `ico`, under
/// `catch_unwind` (a panic is a failed candidate, F18). The decoded image must be square, of the
/// expected side, with the right amount of pixels.
pub(crate) fn decode_wrapped(
    side: u32,
    kind: &ImageKind,
    payload: &[u8],
) -> Result<Vec<u8>, IconError> {
    let bit_count = match kind {
        ImageKind::Png => 32,
        ImageKind::Dib { bit_count, .. } => *bit_count,
    };
    let mut file = Vec::with_capacity(22 + payload.len());
    file.extend_from_slice(&[0, 0, 1, 0, 1, 0]);
    let byte = if side >= 256 { 0 } else { side as u8 };
    file.extend_from_slice(&[byte, byte, 0, 0]);
    file.extend_from_slice(&1_u16.to_le_bytes());
    file.extend_from_slice(&bit_count.to_le_bytes());
    file.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    file.extend_from_slice(&22_u32.to_le_bytes());
    file.extend_from_slice(payload);

    let decoded = catch_unwind(AssertUnwindSafe(|| {
        let directory = IconDir::read(Cursor::new(&file)).ok()?;
        let image = directory.entries().first()?.decode().ok()?;
        Some((image.width(), image.height(), image.into_rgba_data()))
    }));
    let Ok(Some((width, height, rgba))) = decoded else {
        return Err(IconError::BadImage);
    };
    if width != side || height != side || rgba.len() as u64 != 4 * u64::from(side) * u64::from(side)
    {
        return Err(IconError::BadImage);
    }
    Ok(rgba)
}

/// Alpha from the AND mask of a 32-bit DIB without alpha channel: opaque where the bit is 0.
/// Rows are stored bottom to top, bit 7 of a byte is the leftmost pixel, rows are padded to 4
/// bytes. Reads are bounds-checked: a missing byte is transparent.
pub(crate) fn apply_and_mask(rgba: &mut [u8], side: u32, dib: &[u8], mask_offset: usize) {
    let side = side as usize;
    let row_bytes = side.div_ceil(32) * 4;
    for y in 0..side {
        let row_start = mask_offset.saturating_add((side - 1 - y).saturating_mul(row_bytes));
        for x in 0..side {
            let byte = dib
                .get(row_start.saturating_add(x / 8))
                .copied()
                .unwrap_or(0xFF);
            let masked = (byte >> (7 - x % 8)) & 1 == 1;
            if let Some(alpha) = rgba.get_mut((y * side + x) * 4 + 3) {
                *alpha = if masked { 0 } else { 255 };
            }
        }
    }
}

/// Area average with fractional coverage on premultiplied alpha, rounded to the nearest, then
/// un-premultiplied (a transparent colour does not leak into its neighbours). Integer maths:
/// the source pixel `i` covers `[i·target, (i+1)·target)` and the target pixel `d` covers
/// `[d·side, (d+1)·side)` on a common axis.
pub(crate) fn downscale(rgba: &[u8], side: u32, target: u32) -> Vec<u8> {
    let (side, target) = (side as usize, target as usize);
    if target == 0 || side <= target || rgba.len() != 4 * side * side {
        return rgba.to_vec();
    }
    let overlap = |source: usize, dest: usize| -> u64 {
        let low = (source * target).max(dest * side);
        let high = ((source + 1) * target).min((dest + 1) * side);
        high.saturating_sub(low) as u64
    };
    let span = |dest: usize| (dest * side / target)..=(((dest + 1) * side - 1) / target);
    let area = (side * side) as u64;
    let mut out = vec![0_u8; 4 * target * target];
    for dy in 0..target {
        for dx in 0..target {
            let (mut alpha_sum, mut color_sum) = (0_u64, [0_u64; 3]);
            for sy in span(dy) {
                for sx in span(dx) {
                    let weight = overlap(sy, dy) * overlap(sx, dx);
                    let at = (sy * side + sx) * 4;
                    let pixel = &rgba[at..at + 4];
                    let weighted_alpha = weight * u64::from(pixel[3]);
                    alpha_sum += weighted_alpha;
                    for (sum, channel) in color_sum.iter_mut().zip(pixel) {
                        *sum += weighted_alpha * u64::from(*channel);
                    }
                }
            }
            let to = (dy * target + dx) * 4;
            if alpha_sum == 0 {
                continue;
            }
            for (slot, sum) in out[to..to + 3].iter_mut().zip(color_sum) {
                *slot = ((2 * sum + alpha_sum) / (2 * alpha_sum)) as u8;
            }
            out[to + 3] = ((2 * alpha_sum + area) / (2 * area)) as u8;
        }
    }
    out
}

/// PNG of a square RGBA image, refused when it is larger than `max_bytes`.
pub(crate) fn encode_png(rgba: Vec<u8>, side: u32, max_bytes: usize) -> Result<Vec<u8>, IconError> {
    // `from_rgba_data` panics on a wrong length: checked first.
    if side == 0 || rgba.len() as u64 != 4 * u64::from(side) * u64::from(side) {
        return Err(IconError::BadImage);
    }
    let image = IconImage::from_rgba_data(side, side, rgba);
    let mut png = Vec::new();
    image.write_png(&mut png).map_err(|_| IconError::BadImage)?;
    if png.len() > max_bytes || !png.starts_with(&PNG_SIGNATURE) {
        return Err(IconError::BadImage);
    }
    Ok(png)
}
