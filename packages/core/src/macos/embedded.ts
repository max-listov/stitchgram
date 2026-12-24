/** A file that the macOS build of the CLI carries. Other builds do not have it. */
export const embeddedFile = (name: string) =>
  process.platform === 'darwin'
    ? Bun.embeddedFiles.find((blob) => 'name' in blob && String(blob.name).endsWith(name))
    : undefined;
