/** Makes a text (file name, article title) literal inside Markdown, on one line. */
export function escapeMarkdownText(text: string): string {
  return text.replace(/\r\n|\r|\n/g, ' ').replace(/[\\`*_[\]<>~&!]/g, '\\$&');
}
