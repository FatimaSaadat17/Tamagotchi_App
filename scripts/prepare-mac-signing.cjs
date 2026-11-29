const { execFileSync } = require('node:child_process');
const path = require('node:path');
const { Arch } = require('electron-builder');

module.exports = ({ electronPlatformName, appOutDir, packager, arch }) => {
  if (electronPlatformName !== 'darwin' && electronPlatformName !== 'mas') return;
  const bundle = path.join(appOutDir, packager.appInfo.productFilename + '.app');
  const architecture = Arch[arch] === 'x64' ? 'x86_64' : 'arm64';
  for (const [source, executable] of [['mac-calendar.swift', 'pocket-pet-calendar'], ['icloud-files.swift', 'pocket-pet-icloud']]) {
    execFileSync('/usr/bin/xcrun', ['swiftc', '-O', '-target', architecture + '-apple-macos11.0',
      path.join(__dirname, '../desktop', source),
      '-o', path.join(bundle, 'Contents/MacOS', executable)], { stdio: 'inherit' });
  }
  // Finder metadata copied into a build directory can prevent codesign from sealing the bundle.
  execFileSync('/usr/bin/xattr', ['-cr', bundle]);
};
