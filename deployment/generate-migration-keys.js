'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const directory = __dirname;
const privatePath = path.join(directory, 'migration-private.pem');
const publicPath = path.join(directory, 'migration-public.pem');
if (fs.existsSync(privatePath) || fs.existsSync(publicPath)) {
  throw new Error('Les clés de migration existent déjà ; aucune clé ne sera remplacée.');
}
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 3072,
  publicKeyEncoding: { type: 'spki', format: 'pem' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' }
});
fs.writeFileSync(privatePath, privateKey, { mode: 0o600 });
fs.writeFileSync(publicPath, publicKey, { mode: 0o644 });
console.log('Paire de clés créée. Seule la clé publique pourra quitter cette machine.');
