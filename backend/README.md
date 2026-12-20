# Chime backend

- Run `npm ci` and `npm start` from `backend`. MongoDB must support transactions. Use a replica set or a sharded cluster.
- Point liveness checks at `GET /health/live` and readiness checks at `GET /health/ready`. The ready endpoint checks the database with a bounded timeout. Allow at least 10 seconds for shutdown after `SIGTERM`.
- Deploy the frontend and backend together for conversation pagination and presence updates. Run one backend replica. Socket.IO rooms, presence and auth rate limits use per-process memory.
- Run `npm test` for local tests. Set `CHIME_TEST_MONGO_PORT` to the port of a local MongoDB replica set to include transaction and pagination tests. CI starts an isolated replica set automatically.
- Import backend source modules with `#app/` and omit the `.js` suffix. For example, use `#app/libs/db`. Node resolves the alias through `package.json` for the server, scripts, and tests.

## S3 attachments

Set `AWS_REGION` and `S3_ATTACHMENTS_BUCKET` on the backend. The AWS SDK uses its default credential provider chain. Use an IAM role in production and an AWS profile for local development. Text messages work without S3 configuration.

- Use a dedicated private S3 bucket with Block Public Access, Bucket owner enforced and default SSE-S3 encryption. Use an unversioned bucket for this cleanup command. Give the backend role `s3:PutObject` and `s3:GetObject` on `arn:aws:s3:::YOUR_BUCKET/attachments/*`. The cleanup identity also needs `s3:DeleteObject` on that prefix.
- Configure bucket CORS with the exact frontend origins. For example, for local Vite development use `[{"AllowedOrigins":["http://localhost:5173"],"AllowedMethods":["POST"],"AllowedHeaders":["content-type"]}]`. Include the deployed frontend origin for production. [AWS S3 CORS](https://docs.aws.amazon.com/AmazonS3/latest/userguide/ManageCorsUsing.html)
- Each message accepts one attachment up to 10 MiB. Supported extensions are JPG, PNG, WebP, GIF, PDF, TXT and ZIP. The browser POSTs directly to S3 with a five-minute policy that binds the object key, file size, declared MIME type and SHA-256 checksum. The API verifies S3 metadata before committing the message. The API checks current conversation membership before issuing a 60-second download or image preview URL. Anyone who already has that URL can use it until it expires. [Amazon S3 POST policy](https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sigv4-HTTPPOSTConstructPolicy.html)
- Schedule `npm run attachments:cleanup` hourly with the backend environment. It removes up to 500 expired unused uploads per run after a one-hour grace period. Retain files referenced by messages when configuring bucket lifecycle rules.
