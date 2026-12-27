/** A file that the installed program carries. A checkout has none. */
export const embeddedFile = (name: string) =>
  Bun.embeddedFiles.find((blob) => 'name' in blob && String(blob.name).endsWith(name));
