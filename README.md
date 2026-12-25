# ModScan

<div align="center">

[![npm version](https://img.shields.io/npm/v/modscan.svg)](https://www.npmjs.com/package/modscan)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://github.com/Kaizosha/modscan/blob/main/LICENSE)
[![X](https://img.shields.io/badge/X-@KaizoKonpakuu-black)](https://x.com/KaizoKonpakuu)

A powerful CLI tool to scan, analyze, and manage `node_modules` directories with an interactive terminal UI.

![ModScan Demo](preview/preview.gif)

</div>

## ✨ Features

- 🔍 **Smart Scanning**: Scan local or global directories for `node_modules` folders
- 📊 **Interactive UI**: Beautiful terminal interface with detailed statistics
- 📈 **Flexible Sorting**: Sort modules by size, date, name, or path
- 🗑️ **Easy Cleanup**: Delete unnecessary `node_modules` directories
- 🎯 **Smart Filtering**: Filter modules by status, size, or age
- 💾 **Space Tracking**: See how much space the disk really got back
- 🚀 **Performance**: Fast and efficient scanning
- ⌨️ **Keyboard First**: Intuitive keyboard navigation

## 🚀 Quick Start

```bash
# Install globally
npm install -g modscan

# Or use npx
npx modscan
```

## 📖 Usage

```bash
# Scan the current directory and everything below it
modscan

# Scan your home folder and the shared folders of this computer
modscan -g

# Show help, or the version
modscan --help
modscan --version
```

## ⌨️ Keyboard Controls

| Key            | Action                                          |
| -------------- | ----------------------------------------------- |
| `↑/↓`          | Navigate entries                                |
| `ENTER` or `R` | Start/restart scan                              |
| `D` or `dd`    | Delete selected directory, at once and for good |
| `S`            | Sort modules                                    |
| `F`            | Filter modules                                  |
| `Q` or `ESC`   | Quit application, or close a menu               |

## 🛡️ What It Touches

- Only a `node_modules` directory that lies beside a `package.json` is listed, because that one can be installed again. Those inside another `node_modules` belong to it and go with it.
- Symbolic links are never followed, neither while scanning nor while deleting.
- A directory that was replaced after the scan is not deleted. Scan again to see what is there now.
- Hidden directories, `cache`, `tmp` and `temp` directories without a `package.json`, system directories and installed apps are skipped.
- `modscan -g` scans your home folder, `/usr/local/lib`, `/opt`, `/var/www` and `/srv`, or every local drive on Windows. It stays out of other volumes mounted there, such as network drives. To scan one of those, run `modscan` inside it.

**Size** is the space on disk, as `du` counts it. **Freed** is what the disk got back: a file that pnpm links from its store stays in the store and does not count. Copies that share their storage, such as APFS clones, look like ordinary files, so for those both numbers can be too high.

## 🛠️ Development

```bash
# Clone the repository
git clone https://github.com/Kaizosha/modscan.git
cd modscan

# Install dependencies
npm install

# Start development
npm start

# Run the tests
npm test

# Run linting
npm run lint

# Format code
npm run format
```

## 📋 Requirements

- Node.js >= 18.0.0
- Terminal with Unicode support

## 🤝 Contributing

Contributions are welcome! Please feel free to submit a Pull Request.

1. Fork the repository
2. Create your feature branch (`git checkout -b feature/amazing-feature`)
3. Commit your changes (`git commit -m 'Add some amazing feature'`)
4. Push to the branch (`git push origin feature/amazing-feature`)
5. Open a Pull Request

## 📄 License

This project is licensed under the MIT License - see the [LICENSE](LICENSE) file for details.

## 🙏 Acknowledgments

- [blessed](https://github.com/chjj/blessed) - Terminal UI library
