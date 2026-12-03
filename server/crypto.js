'use strict';
// AES-256-GCM encryption helpers for stored credentials & backup files,
// plus key hashing utilities for API keys.
const crypto = require('crypto');
const config = require('./config');

// Derive a stable 32-byte key from whatever ENCRYPTION_KEY value we have.
const KEY = crypto.createHash('sha256').update(String(config.encryptionKey)).digest();

const PREFIX = 'v1';

function encrypt(plainText) {
  if (plainText === null || plainText === undefined) return '';
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const encrypted = Buffer.concat([cipher.update(String(plainText), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [PREFIX, iv.toString('base64'), tag.toString('base64'), encrypted.toString('base64')].join(':');
}

function decrypt(payload) {
  if (!payload) return '';
  const parts = String(payload).split(':');
  if (parts.length !== 4 || parts[0] !== PREFIX) {
    // Tolerate legacy plaintext values instead of crashing
    return String(payload);
  }
  const [, ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64, 'base64');
  const tag = Buffer.from(tagB64, 'base64');
  const data = Buffer.from(dataB64, 'base64');
  const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function encryptBuffer(buffer) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', KEY, iv);
  const encrypted = Buffer.concat([cipher.update(buffer), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([Buffer.from('ZKDB1\n', 'utf8'), iv, tag, encrypted]);
}

function decryptBuffer(buffer) {
  const magic = Buffer.from('ZKDB1\n', 'utf8');
  if (buffer.subarray(0, magic.length).equals(magic)) {
    const iv = buffer.subarray(magic.length, magic.length + 12);
    const tag = buffer.subarray(magic.length + 12, magic.length + 28);
    const data = buffer.subarray(magic.length + 28);
    const decipher = crypto.createDecipheriv('aes-256-gcm', KEY, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]);
  }
  return buffer; // not encrypted — return as-is
}

function sha256(input) {
  return crypto.createHash('sha256').update(String(input)).digest('hex');
}

function randomToken(bytes) {
  return crypto.randomBytes(bytes || 32).toString('hex');
}

function generateApiKey() {
  // zkd_live_<48 hex chars>
  return 'zkd_' + crypto.randomBytes(24).toString('hex');
}

function generatePassword(length) {
  const len = length || 20;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%^&*-_=+';
  const bytes = crypto.randomBytes(len);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

// SQL / identifier helpers
function escapeIdentifier(ident) {
  return String(ident).replace(/`/g, '``');
}

module.exports = { encrypt, decrypt, encryptBuffer, decryptBuffer, sha256, randomToken, generateApiKey, generatePassword, escapeIdentifier };
