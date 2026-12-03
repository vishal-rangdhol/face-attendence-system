function requireEnvSecret(name: string, hint: string, minLength = 1): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`FATAL: ${name} environment variable is missing. ${hint}`);
  }
  if (value.length < minLength) {
    throw new Error(`FATAL: ${name} must be at least ${minLength} characters long.`);
  }
  return value;
}

export const config = {
  port: Number(process.env.PORT || 3000),
  couchbase: {
    host: process.env.COUCHBASE_HOST || "localhost",
    queryPort: Number(process.env.COUCHBASE_QUERY_PORT || 8093),
    adminPort: Number(process.env.COUCHBASE_ADMIN_PORT || 8091),
    user: process.env.COUCHBASE_USER || "attendance_backend",
    pass: requireEnvSecret("COUCHBASE_PASS", "Set the Couchbase application password in backend/.env."),
    bucket: process.env.COUCHBASE_BUCKET || "attendance_system",
    scope: process.env.COUCHBASE_SCOPE || "app",
  },
  thresholds: {
    defaultSimilarity: Number(process.env.DEFAULT_SIMILARITY_THRESHOLD || 0.85),
  },
  security: {
    biometricKey: requireEnvSecret(
      "BIOMETRIC_ENCRYPTION_KEY",
      "It is required to encrypt biometric templates at rest using AES-256-GCM. Generate with: openssl rand -hex 32",
      32
    ),
  },
};
