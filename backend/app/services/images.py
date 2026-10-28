"""Image intake: size limits, format checks, decoding and metadata stripping."""

from io import BytesIO

import numpy as np
from fastapi import UploadFile
from PIL import Image, ImageOps

from app.config import get_settings
from app.errors import AppError

MAX_PIXELS = 25_000_000
JPEG_MAGIC = b"\xff\xd8\xff"
PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def read_upload(upload: UploadFile) -> bytes:
    limit = get_settings().max_upload_bytes
    data = upload.file.read(limit + 1)  # read one byte past the limit to detect oversize files
    if len(data) > limit:
        raise AppError(
            413, "FILE_TOO_LARGE", f"The image must be {get_settings().max_upload_mb} MB or smaller."
        )
    if not data:
        raise AppError(422, "EMPTY_FILE", "The uploaded file is empty.")
    return data


def decode_image(data: bytes) -> Image.Image:
    """Validate and decode a JPEG/PNG. Content is checked by magic bytes, not the file name."""
    if not (data.startswith(JPEG_MAGIC) or data.startswith(PNG_MAGIC)):
        raise AppError(415, "UNSUPPORTED_IMAGE", "Only JPEG and PNG images are supported.")
    try:
        with Image.open(BytesIO(data)) as probe:
            width, height = probe.size
            probe.verify()
    except Exception:  # Pillow raises several error types for corrupt input
        raise AppError(422, "INVALID_IMAGE", "The file could not be read as a valid image.")
    if width * height > MAX_PIXELS:
        raise AppError(413, "IMAGE_TOO_LARGE", "The image dimensions are too large.")

    # verify() leaves the image unusable, so reopen it for real decoding.
    image = Image.open(BytesIO(data))
    image.load()
    image = ImageOps.exif_transpose(image).convert("RGB")  # honour rotation, convert to RGB
    side = get_settings().image_max_side
    image.thumbnail((side, side))
    return image


def to_array(image: Image.Image) -> np.ndarray:
    return np.asarray(image, dtype=np.uint8)


def encode_jpeg(image: Image.Image) -> bytes:
    """Re-encode as JPEG. This drops EXIF/GPS metadata from stored photos."""
    buffer = BytesIO()
    image.save(buffer, format="JPEG", quality=90)
    return buffer.getvalue()


def quality_warnings(image: Image.Image) -> list[str]:
    """Non-blocking hints about photo quality, shown before a face is enrolled."""
    warnings: list[str] = []
    width, height = image.size
    if min(width, height) < 320:
        warnings.append("The photo is small. A larger, sharper photo gives more reliable matches.")
    gray = np.asarray(image.convert("L"), dtype=np.float32)
    brightness = float(gray.mean())
    if brightness < 60:
        warnings.append("The photo is dark. Use more light on the face.")
    elif brightness > 215:
        warnings.append("The photo is very bright. Avoid strong light or glare behind or on the face.")
    if float(gray.std()) < 20:
        warnings.append("The photo has very little contrast. Check that the face is in focus.")
    return warnings
