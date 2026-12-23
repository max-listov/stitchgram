/**
 * What an installer has to know about StitchGram before it is on a computer: where its releases are,
 * whose signature they carry and which command answers for it. Data only, so a screen can import it.
 * The shape is `ProductDescriptionSchema` of `stitchkit/products`.
 *
 * A release is signed with every key named here, and `scripts/install.sh` carries the last one.
 */
export const product = {
  id: 'stitchgram',
  label: 'StitchGram',
  repository: 'max-listov/stitchgram',
  command: '~/.local/bin/stitchgram',
  /** Ed25519 public keys as SPKI PEM. Two only while the key changes: the previous one, then the new one. */
  publicKeys: {
    'stitchgram-2026-12-23': `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAeirAqQDB6wMVSNGppfd48GZcwYBo/cSD1kdnzIc065c=
-----END PUBLIC KEY-----
`,
  },
} as const;
