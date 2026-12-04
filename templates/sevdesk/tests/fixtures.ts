// Shared by the tests and the test Worker, which cannot import miniflare.

// A synthetic PNG's first bytes, which are not valid UTF-8 text.
export const receipt = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xfe]);
