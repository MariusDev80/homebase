import * as v from 'valibot';
import { DataError } from '../data-error';
import {
  RESOURCE_LIMITS,
  type ResourceArticle,
  type ResourceArticleSummary,
  type ResourceCategory,
  type ResourceImage,
  type ResourceLinkChoice,
  type ResourceSearchPage,
} from '../resources';
import { hasInstantShape } from '../time-formats';

// Validation of the Rust resource responses (spec resources section 3): the bounds of V12, anything
// else is `corrupt_data`. Row counts (categories, articles, tags, images, choices) are not bounded
// here: V12 does not bound them, Rust enforces them on write.

/** Exactly the shape of V12 (8-4-4-4-12, lowercase hexadecimal). */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** An address as V12 stores it: http(s), printable ASCII without space. */
const LINK_URL = /^https?:\/\/[!-~]+$/;

const uuid = () => v.pipe(v.string(), v.regex(UUID));
const instant = () => v.pipe(v.string(), v.check(hasInstantShape));

/** At most `max` code points, no NUL. */
const bounded = (max: number) =>
  v.pipe(
    v.string(),
    v.check((value) => !value.includes('\0') && [...value].length <= max),
  );

/** `bounded` and not made of spaces only (SQLite `trim` removes spaces). */
const label = (max: number) =>
  v.pipe(
    bounded(max),
    v.check((value) => /[^ ]/.test(value)),
  );

const sized = (max: number) => v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(max));

const categorySchema = v.pipe(
  v.strictObject({
    id: uuid(),
    parentId: v.nullable(uuid()),
    name: label(RESOURCE_LIMITS.categoryNameMaxChars),
    createdAt: instant(),
    updatedAt: instant(),
  }),
  v.check((category) => category.parentId !== category.id),
);

const tags = () => v.array(label(RESOURCE_LIMITS.tagMaxChars));
const title = () => label(RESOURCE_LIMITS.articleTitleMaxChars);
// 100 000 code points are 400 000 bytes at most: the byte bound of V12 needs no separate check.
const body = () => bounded(RESOURCE_LIMITS.bodyMaxChars);

const summaryEntries = {
  id: uuid(),
  title: title(),
  categoryId: v.nullable(uuid()),
  tags: tags(),
  createdAt: instant(),
  updatedAt: instant(),
};

const pinSchema = v.strictObject({
  view: v.union([v.picklist(['all', 'none']), uuid()]),
  pinnedAt: instant(),
});

const summarySchema = v.strictObject({ ...summaryEntries, pins: v.array(pinSchema) });

const imageSchema = v.pipe(
  v.strictObject({
    id: uuid(),
    path: v.string(),
    width: sized(RESOURCE_LIMITS.maxGifSide),
    height: sized(RESOURCE_LIMITS.maxGifSide),
    byteSize: sized(RESOURCE_LIMITS.maxImageBytes),
  }),
  v.check(
    (image) => image.path === `images/${image.id}.webp` || image.path === `images/${image.id}.gif`,
  ),
);

const articleSchema = v.strictObject({
  ...summaryEntries,
  body: body(),
  images: v.array(imageSchema),
});

const searchPageSchema = v.strictObject({
  documents: v.array(
    v.strictObject({
      id: uuid(),
      title: title(),
      body: body(),
      categoryId: v.nullable(uuid()),
      tags: tags(),
    }),
  ),
  next: v.nullable(uuid()),
});

const linkChoiceSchema = v.strictObject({
  id: uuid(),
  url: v.pipe(v.string(), v.maxLength(RESOURCE_LIMITS.maxLinkUrlBytes), v.regex(LINK_URL)),
  choice: v.picklist(['trusted', 'blocked']),
  createdAt: instant(),
  updatedAt: instant(),
});

function corrupt(what: string): DataError {
  return new DataError('corrupt_data', `Unexpected ${what} shape from Rust`);
}

function parse<S extends v.GenericSchema>(schema: S, value: unknown, what: string) {
  const result = v.safeParse(schema, value);
  if (!result.success) throw corrupt(what);
  return result.output;
}

export function parseResourceCategory(value: unknown): ResourceCategory {
  return parse(categorySchema, value, 'ResourceCategory');
}

export function parseResourceCategoryList(value: unknown): ResourceCategory[] {
  return parse(v.array(categorySchema), value, 'ResourceCategory list');
}

export function parseResourceArticleSummary(value: unknown): ResourceArticleSummary {
  return parse(summarySchema, value, 'ResourceArticleSummary');
}

export function parseResourceArticleSummaryList(value: unknown): ResourceArticleSummary[] {
  return parse(v.array(summarySchema), value, 'ResourceArticleSummary list');
}

export function parseResourceArticle(value: unknown): ResourceArticle {
  return parse(articleSchema, value, 'ResourceArticle');
}

export function parseResourceImage(value: unknown): ResourceImage {
  return parse(imageSchema, value, 'ResourceImage');
}

export function parseResourceSearchPage(value: unknown): ResourceSearchPage {
  return parse(searchPageSchema, value, 'ResourceSearchPage');
}

export function parseResourceLinkChoice(value: unknown): ResourceLinkChoice {
  return parse(linkChoiceSchema, value, 'ResourceLinkChoice');
}

export function parseResourceLinkChoiceList(value: unknown): ResourceLinkChoice[] {
  return parse(v.array(linkChoiceSchema), value, 'ResourceLinkChoice list');
}

/** Raw bytes of `resource_image_read`: 1 byte to 5 MiB. */
export function parseResourceImageBytes(value: unknown): ArrayBuffer {
  if (
    !(value instanceof ArrayBuffer) ||
    value.byteLength < 1 ||
    value.byteLength > RESOURCE_LIMITS.maxImageBytes
  ) {
    throw corrupt('image bytes');
  }
  return value;
}
