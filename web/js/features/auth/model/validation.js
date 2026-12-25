/**
 * Client-side checks for the auth and account forms. They mirror the
 * identity service's rules (codeleaf/services/identity/domain/policies.py) so
 * most mistakes are caught before a request; the server stays authoritative.
 *
 * Every validator returns null when the input is fine, otherwise
 * {message, fields: {[field]: message}} (field names match the API's).
 */

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 1024;
export const BIO_MAX = 500;
export const MAX_LINKS = 20;

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
const PHONE = /^\+?[0-9 ()-]{6,30}$/;
const CODE = /^[0-9]{6}$/;

const problem = (field, message) => ({ message, fields: field ? { [field]: message } : {} });
const trim = (value) => String(value ?? '').trim();

/** @returns {string|null} why the password is not acceptable */
export function passwordProblem(password) {
  const value = String(password ?? '');
  if (value.length < PASSWORD_MIN) return `Password must contain at least ${PASSWORD_MIN} characters.`;
  if (value.length > PASSWORD_MAX) return `Password must be at most ${PASSWORD_MAX} characters.`;
  return null;
}

/** @param {{email: string, password: string}} input */
export function validateSignIn({ email, password }) {
  if (!trim(email) || !password) return problem(!trim(email) ? 'email' : 'password', 'Enter your email and password.');
  if (!EMAIL.test(trim(email))) return problem('email', 'Enter a valid email address.');
  return null;
}

/** @param {{name: string, college: string, email: string, password: string}} input */
export function validateSignUp({ name, college, email, password }) {
  const missing = ['name', 'college', 'email', 'password'].find((key) => !trim({ name, college, email, password }[key]));
  if (missing) return problem(missing, 'Enter your name, college, email, and password.');
  const nameLength = trim(name).length;
  if (nameLength < 2 || nameLength > 100) return problem('name', 'Name must be between 2 and 100 characters.');
  if (trim(college).length < 2 || trim(college).length > 180) return problem('college', 'College or university is required.');
  if (!EMAIL.test(trim(email))) return problem('email', 'Enter a valid email address.');
  const weak = passwordProblem(password);
  return weak ? problem('password', weak) : null;
}

/** @param {string} code the emailed 6-digit code */
export function validateCode(code) {
  return CODE.test(trim(code)) ? null : problem('code', 'Enter the 6-digit verification code.');
}

/** @param {string} email */
export function validateEmailOnly(email) {
  if (!trim(email)) return problem('email', 'Enter your email address.');
  return EMAIL.test(trim(email)) ? null : problem('email', 'Enter a valid email address.');
}

/** @param {{token: string, password: string, confirm: string}} input */
export function validateReset({ token, password, confirm }) {
  if (!trim(token)) return problem(null, 'This reset link is missing or invalid.');
  const weak = passwordProblem(password);
  if (weak) return problem('newPassword', weak);
  return password === confirm ? null : problem('confirm', 'Passwords do not match.');
}

/** @param {{currentPassword: string, newPassword: string, confirm: string}} input */
export function validatePasswordChange({ currentPassword, newPassword, confirm }) {
  if (!currentPassword) return problem('currentPassword', 'Enter your current password.');
  const weak = passwordProblem(newPassword);
  if (weak) return problem('newPassword', weak);
  return newPassword === confirm ? null : problem('confirm', 'New passwords do not match.');
}

/**
 * Personal details on the account page. Only the keys present are checked.
 * @param {{name?: string, college?: string, bio?: string, phone?: string}} profile
 */
export function validateProfile(profile) {
  if ('name' in profile) {
    const length = trim(profile.name).length;
    if (length < 2 || length > 100) return problem('name', 'Name must be between 2 and 100 characters.');
  }
  if ('college' in profile) {
    const length = trim(profile.college).length;
    if (length < 2 || length > 180) return problem('college', 'College or university is required.');
  }
  if ('bio' in profile && trim(profile.bio).length > BIO_MAX) return problem('bio', `Bio must be at most ${BIO_MAX} characters.`);
  if ('phone' in profile && trim(profile.phone) && !PHONE.test(trim(profile.phone))) {
    return problem('phone', 'Enter a valid phone number.');
  }
  return null;
}

/**
 * Social links: at most 20, each http(s) and at most 300 characters.
 * @param {{label: string, url: string}[]} links already stripped of empty rows
 */
export function validateLinks(links) {
  if (links.length > MAX_LINKS) return problem('links', `Add at most ${MAX_LINKS} links.`);
  const index = links.findIndex((link) => !/^https?:\/\//i.test(link.url) || link.url.length > 300);
  return index < 0 ? null
    : problem(`links.${index}.url`, 'Links must start with https:// or http:// (max 300 characters).');
}
