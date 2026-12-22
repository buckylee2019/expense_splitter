const { Storage } = require('@google-cloud/storage');
const crypto = require('crypto');
const {
  ALLOWED_IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  normalizeImageMimeType,
  detectImageMimeFromBuffer,
} = require('./receiptUtils');

class GCSService {
  constructor() {
    this.storage = new Storage();
    this.bucketName = process.env.PHOTOS_BUCKET_NAME;
    this.photosBaseUrl = process.env.PHOTOS_BASE_URL;
    // Receipt photos live in a separate, non-public bucket and are only served
    // through the API to members of the expense's group
    this.receiptsBucketName = process.env.RECEIPTS_BUCKET_NAME;
  }

  async uploadReceipt(buffer, groupId, contentType = 'image/jpeg') {
    const safeType = normalizeImageMimeType(contentType) || 'image/jpeg';
    const randomString = crypto.randomBytes(16).toString('hex');
    const key = `receipts/${groupId}/${Date.now()}-${randomString}.${this.getFileExtension(safeType)}`;
    await this.storage.bucket(this.receiptsBucketName).file(key).save(buffer, {
      contentType: safeType,
      metadata: { metadata: { groupId, uploadedAt: new Date().toISOString() } }
    });
    return key;
  }

  // Returns a readable stream of the receipt image plus its content type
  async openReceipt(key) {
    const file = this.storage.bucket(this.receiptsBucketName).file(key);
    const [metadata] = await file.getMetadata();
    return {
      stream: file.createReadStream(),
      contentType: normalizeImageMimeType(metadata.contentType) || 'image/jpeg'
    };
  }

  // Reads a stored receipt into memory with a strict byte ceiling (used when re-reading multiple pages)
  async readReceiptBuffer(key, maxBytes = MAX_IMAGE_BYTES) {
    if (maxBytes <= 0) {
      const err = new Error('Stored receipt image exceeds size limit');
      err.code = 'RECEIPT_TOO_LARGE';
      throw err;
    }
    const file = this.storage.bucket(this.receiptsBucketName).file(key);
    const [metadata] = await file.getMetadata();
    const declaredSize = Number(metadata.size);
    if (Number.isFinite(declaredSize) && declaredSize > maxBytes) {
      const err = new Error('Stored receipt image exceeds size limit');
      err.code = 'RECEIPT_TOO_LARGE';
      throw err;
    }
    const buffer = await new Promise((resolve, reject) => {
      const chunks = [];
      let total = 0;
      const stream = file.createReadStream();
      stream.on('data', (chunk) => {
        total += chunk.length;
        if (total > maxBytes) {
          stream.destroy();
          const err = new Error('Stored receipt image exceeds size limit');
          err.code = 'RECEIPT_TOO_LARGE';
          reject(err);
          return;
        }
        chunks.push(chunk);
      });
      stream.on('error', reject);
      stream.on('end', () => resolve(Buffer.concat(chunks, total)));
    });
    const detected = detectImageMimeFromBuffer(buffer);
    if (!detected) {
      const err = new Error('Stored receipt image is invalid');
      err.code = 'INVALID_RECEIPT_IMAGE';
      throw err;
    }
    return { buffer, contentType: detected };
  }

  async deleteReceipt(key) {
    try {
      await this.storage.bucket(this.receiptsBucketName).file(key).delete({ ignoreNotFound: true });
    } catch (error) {
      console.error('Error deleting receipt from GCS:', error);
    }
  }

  async uploadGroupPhoto(base64Data, groupId, contentType = 'image/jpeg') {
    try {
      const base64Content = base64Data.replace(/^data:image\/[a-z]+;base64,/, '');
      const buffer = Buffer.from(base64Content, 'base64');

      const timestamp = Date.now();
      const randomString = crypto.randomBytes(8).toString('hex');
      const extension = this.getFileExtension(contentType);
      const key = `groups/${groupId}/photo-${timestamp}-${randomString}.${extension}`;

      const bucket = this.storage.bucket(this.bucketName);
      const file = bucket.file(key);

      await file.save(buffer, {
        contentType,
        metadata: {
          cacheControl: 'public, max-age=31536000',
          metadata: {
            groupId,
            uploadedAt: new Date().toISOString()
          }
        }
      });

      const url = `${this.photosBaseUrl}/${key}`;
      console.log(`Photo uploaded successfully: ${url}`);
      return url;
    } catch (error) {
      console.error('Error uploading photo to GCS:', error);
      throw new Error(`Failed to upload photo: ${error.message}`);
    }
  }

  async uploadUserAvatar(base64Data, userId, contentType = 'image/jpeg') {
    try {
      const base64Content = base64Data.replace(/^data:image\/[a-z]+;base64,/, '');
      const buffer = Buffer.from(base64Content, 'base64');

      const timestamp = Date.now();
      const randomString = crypto.randomBytes(8).toString('hex');
      const extension = this.getFileExtension(contentType);
      const key = `users/${userId}/avatar-${timestamp}-${randomString}.${extension}`;

      const bucket = this.storage.bucket(this.bucketName);
      const file = bucket.file(key);

      await file.save(buffer, {
        contentType,
        metadata: {
          cacheControl: 'public, max-age=31536000',
          metadata: {
            userId,
            uploadedAt: new Date().toISOString()
          }
        }
      });

      const url = `${this.photosBaseUrl}/${key}`;
      console.log(`Avatar uploaded successfully: ${url}`);
      return url;
    } catch (error) {
      console.error('Error uploading avatar to GCS:', error);
      throw new Error(`Failed to upload avatar: ${error.message}`);
    }
  }

  async deleteUserAvatar(avatarUrl) {
    try {
      const key = this.extractKeyFromUrl(avatarUrl);
      if (!key) {
        console.warn('Could not extract GCS key from avatar URL:', avatarUrl);
        return;
      }

      const bucket = this.storage.bucket(this.bucketName);
      await bucket.file(key).delete();
      console.log(`Avatar deleted successfully: ${key}`);
    } catch (error) {
      console.error('Error deleting avatar from GCS:', error);
      // Don't throw error for delete operations to avoid breaking profile updates
    }
  }

  async deleteGroupPhoto(photoUrl) {
    try {
      const key = this.extractKeyFromUrl(photoUrl);
      if (!key) {
        console.warn('Could not extract GCS key from photo URL:', photoUrl);
        return;
      }

      const bucket = this.storage.bucket(this.bucketName);
      await bucket.file(key).delete();
      console.log(`Group photo deleted successfully: ${key}`);
    } catch (error) {
      console.error('Error deleting group photo from GCS:', error);
      // Don't throw error for delete operations to avoid breaking group updates
    }
  }

  extractKeyFromUrl(url) {
    try {
      if (!url || !this.photosBaseUrl) {
        return null;
      }

      // Handle GCS URL format: https://storage.googleapis.com/<bucket>/<key>
      if (url.includes(this.photosBaseUrl)) {
        const key = url.replace(this.photosBaseUrl + '/', '');
        return key || null;
      }

      // Handle legacy CloudFront URLs during migration
      // Extract the path portion (groups/xxx/photo-xxx.jpg or users/xxx/avatar-xxx.jpg)
      const match = url.match(/((?:groups|users)\/[^?]+)/);
      return match ? match[1] : null;
    } catch (error) {
      console.error('Error extracting GCS key from URL:', error);
      return null;
    }
  }

  getFileExtension(contentType) {
    const extensions = {
      'image/jpeg': 'jpg',
      'image/jpg': 'jpg',
      'image/png': 'png',
      'image/gif': 'gif',
      'image/webp': 'webp'
    };

    return extensions[contentType.toLowerCase()] || 'jpg';
  }

  detectContentType(base64Data) {
    if (typeof base64Data === 'string' && base64Data.toLowerCase().startsWith('data:image/')) {
      const match = base64Data.match(/^data:image\/([a-z]+);base64,/i);
      if (match) {
        return `image/${match[1].toLowerCase()}`;
      }
    }

    return 'image/jpeg';
  }

  validateImage(base64Data, { checkMagicBytes = false } = {}) {
    try {
      if (typeof base64Data !== 'string' || base64Data.length === 0) {
        return { isValid: false, error: 'Invalid base64 format' };
      }

      const dataUrlMatch = base64Data.match(/^data:image\/([a-z]+);base64,/i);
      const base64Content = dataUrlMatch ? base64Data.slice(dataUrlMatch[0].length) : base64Data;

      if (!base64Content || base64Content.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64Content)) {
        return { isValid: false, error: 'Invalid base64 format' };
      }

      const padding = base64Content.endsWith('==') ? 2 : (base64Content.endsWith('=') ? 1 : 0);
      const sizeInBytes = Math.floor((base64Content.length * 3) / 4) - padding;
      const maxSizeInBytes = MAX_IMAGE_BYTES;

      if (sizeInBytes <= 0) {
        return { isValid: false, error: 'Image is empty' };
      }

      if (sizeInBytes > maxSizeInBytes) {
        return {
          isValid: false,
          error: `Image too large: ${Math.round(sizeInBytes / 1024 / 1024)}MB. Maximum: 10MB`
        };
      }

      const contentType = dataUrlMatch ? `image/${dataUrlMatch[1].toLowerCase()}` : 'image/jpeg';

      if (!ALLOWED_IMAGE_TYPES.includes(contentType)) {
        return {
          isValid: false,
          error: `Unsupported image format: ${contentType}. Allowed: JPEG, PNG, GIF, WebP`
        };
      }

      let resolvedType = normalizeImageMimeType(contentType);
      if (checkMagicBytes) {
        // Decode only the first 16 base64 chars (12 bytes) needed for magic-byte signatures
        const headerBuffer = Buffer.from(base64Content.slice(0, 16), 'base64');
        const detected = detectImageMimeFromBuffer(headerBuffer);
        if (!detected) {
          return {
            isValid: false,
            error: 'Unsupported or corrupted image content. Allowed: JPEG, PNG, GIF, WebP'
          };
        }
        if (dataUrlMatch && detected !== resolvedType) {
          return {
            isValid: false,
            error: 'Image content does not match its declared format'
          };
        }
        resolvedType = detected;
      }

      return { isValid: true, contentType: resolvedType, sizeInBytes };
    } catch (error) {
      return { isValid: false, error: `Validation error: ${error.message}` };
    }
  }
}

module.exports = new GCSService();
