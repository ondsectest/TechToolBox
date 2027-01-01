# Authentication & Account Recovery — User Stories

## US-01: User Sign-Up Validation
As a new user, I want clear validation when registering so my account is created safely.

### Acceptance Criteria
- AC-1: `email` is required, must be a valid email format, and must be unique (duplicate registration returns HTTP 409).
- AC-2: `password` is mandatory and must be between 12 and 128 characters.
- AC-3: `role` must be one of: USER, MODERATOR, ADMIN; standard sign-up cannot set ADMIN role (HTTP 403).

## US-02: Brute-Force Lockout & OTP Expiry
As a security engineer, I want login and OTP verification protected against abuse.

### Acceptance Criteria
- AC-4: Account lockout must trigger after 5 failed login attempts within 15 minutes and return HTTP 429.
- AC-5: One-time password (OTP) codes expire within 5 minutes and cannot be reused after successful verification.
- AC-6: Password reset requests are rate-limited to 5 requests per hour per email address.

## US-03: Session & PII Hygiene
- AC-7: Expired or revoked session tokens must be rejected with HTTP 401.
- AC-8: Password hashes, OTP secrets, and PII must never be returned in API responses or stack traces.
