const { readFileSync } = require('node:fs');
const { parseEnv } = require('node:util');

const googleId = /^[a-z\d_-]+\.apps\.googleusercontent\.com$/i;
const outlookId = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i;

function readCalendarConfig(files, environment = process.env) {
  const settings = Object.create(null);
  for (const file of files) {
    try {
      Object.assign(settings, parseEnv(readFileSync(file, 'utf8')));
    } catch (error) {
      if (error.code !== 'ENOENT') throw new Error('Could not read the calendar environment file. Check the path and file permissions.');
    }
  }
  const read = (name) => (environment[name] ?? settings[name] ?? '').trim();
  const googleClientId = read('POCKET_PET_GOOGLE_CLIENT_ID');
  const googleClientSecret = read('POCKET_PET_GOOGLE_CLIENT_SECRET');
  const outlookClientId = read('POCKET_PET_OUTLOOK_CLIENT_ID');
  return {
    google: googleClientId.length <= 200 && googleId.test(googleClientId) && googleClientSecret && googleClientSecret.length <= 200
      ? { clientId: googleClientId, clientSecret: googleClientSecret } : null,
    outlook: outlookId.test(outlookClientId) ? { clientId: outlookClientId } : null,
  };
}

module.exports = { readCalendarConfig };
