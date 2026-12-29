const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// Configuration locale privée, jamais incluse dans la livraison. Les variables
// explicitement fournies par l'environnement restent prioritaires, même vides.
const envFile = process.env.RELOOKING_ENV_FILE || path.join(__dirname, '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || Object.prototype.hasOwnProperty.call(process.env, match[1])) continue;
    let value = match[2];
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    process.env[match[1]] = value;
  }
}

// Aperçu de développement uniquement : aucune base ni configuration n'a été fournie.
// Le serveur de production (npm start) conserve les exigences de secrets et d'authentification.
const hasLaunchConfiguration = Boolean(
  process.env.DATABASE_URL ||
  process.env.RELOOKING_PUBLIC_ACCESS ||
  process.env.RELOOKING_ADMIN_PASSWORD ||
  process.env.RELOOKING_SESSION_SECRET
);

if (!hasLaunchConfiguration) {
  process.env.RELOOKING_PUBLIC_ACCESS = 'true';
  process.env.RELOOKING_RUNTIME_AUTH = 'true';
  process.env.RELOOKING_ADMIN_PASSWORD = crypto.randomBytes(24).toString('base64url');
  process.env.RELOOKING_SESSION_SECRET = crypto.randomBytes(48).toString('base64url');
  if (!process.argv.slice(2).includes('--host')) process.argv.push('--host', '127.0.0.1');
  console.warn('Aperçu local de développement, sans MySQL. Utilisez npm start avec les secrets et DATABASE_URL pour la production.');
}

require('./server.js');
