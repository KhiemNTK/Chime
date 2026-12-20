import {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { createPresignedPost } from '@aws-sdk/s3-presigned-post';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { HttpError } from '#app/services/auth.service';

const uploadUrlSeconds = 300;
const downloadUrlSeconds = 60;
let client;

const getStorage = () => {
  const Bucket = process.env.S3_ATTACHMENTS_BUCKET?.trim();
  const region = process.env.AWS_REGION?.trim();
  if (!Bucket || !region) throw new HttpError(503, 'File attachments are unavailable');
  client ??= new S3Client({ region });
  return { client, Bucket };
};

const keyFor = (id) => `attachments/${id}`;

export const signUpload = (upload) => {
  const { client, Bucket } = getStorage();
  return createPresignedPost(client, {
    Bucket,
    Key: keyFor(upload._id),
    Expires: uploadUrlSeconds,
    Conditions: [['content-length-range', upload.size, upload.size]],
    Fields: {
      'Content-Type': upload.contentType,
      'x-amz-checksum-algorithm': 'SHA256',
      'x-amz-checksum-sha256': upload.checksum,
    },
  });
};

export const verifyUpload = async (upload) => {
  const { client, Bucket } = getStorage();
  let object;
  try {
    object = await client.send(
      new HeadObjectCommand({ Bucket, Key: keyFor(upload._id), ChecksumMode: 'ENABLED' }),
      { abortSignal: AbortSignal.timeout(6000) },
    );
  } catch (error) {
    const status = error.$metadata?.httpStatusCode;
    if (status === 404) throw new HttpError(410, 'Uploaded file is unavailable. Upload it again.');
    throw error;
  }
  if (
    object.ContentLength !== upload.size ||
    object.ContentType !== upload.contentType ||
    object.ChecksumSHA256 !== upload.checksum
  ) {
    throw new HttpError(409, 'The uploaded file does not match the selected file');
  }
};

export const signDownload = (attachment, preview) => {
  const { client, Bucket } = getStorage();
  const fileName = encodeURIComponent(attachment.name).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const inline = preview && attachment.contentType.startsWith('image/');
  return getSignedUrl(
    client,
    new GetObjectCommand({
      Bucket,
      Key: keyFor(attachment._id),
      ResponseContentType: inline ? attachment.contentType : 'application/octet-stream',
      ResponseContentDisposition: `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${fileName}`,
      ResponseCacheControl: 'private, no-store',
    }),
    { expiresIn: downloadUrlSeconds },
  );
};

export const deleteUpload = (id) => {
  const { client, Bucket } = getStorage();
  return client.send(new DeleteObjectCommand({ Bucket, Key: keyFor(id) }), {
    abortSignal: AbortSignal.timeout(6000),
  });
};
