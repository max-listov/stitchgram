import { Api } from "teleproto";

/** The largest available still image is selected by dimensions, independently of compressed byte size. */
export function originalPhotoSize(photo: Api.Photo) {
	const sizes = photo.sizes.filter(
		(size) =>
			size instanceof Api.PhotoSize || size instanceof Api.PhotoSizeProgressive,
	);
	return sizes.sort((a, b) => a.w * a.h - b.w * b.h).at(-1);
}
export function photoSizeBytes(size: Api.PhotoSize | Api.PhotoSizeProgressive) {
	return size instanceof Api.PhotoSizeProgressive
		? Math.max(...size.sizes)
		: size.size;
}
