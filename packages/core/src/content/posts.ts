export function postTitle(text: string): string {
  const firstLine = text
    .split('\n')
    .map((line) => line.replace(/<[^>]*>/g, '').trim())
    .find(Boolean);

  return firstLine ?? '';
}

export function postFolderName(index: number, text: string): string {
  const prefix = String(index).padStart(2, '0');
  const title = postTitle(text)
    .normalize('NFKC')
    .replace(/[/:\\?%*"<>|]/g, ' ')
    .replace(/\s+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 90);

  return title ? `${prefix}_${title}` : prefix;
}
