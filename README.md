# Mermaid Diagram Renderer (Localized)

An open-source Chrome extension that automatically detects raw Mermaid code blocks on any web page (including Google Search, Claude, Gemini, etc.) and renders them into beautiful, interactive SVG diagrams on the fly.

Based on the original extension [Mermaid Diagram Renderer](https://chromewebstore.google.com/detail/mermaid-diagram-renderer/nkibajfnnjepkifomnfcgoeolhomfbbl) by *shiinaneko*.

## Features
- **Dynamic Content Tracking**: Works seamlessly on modern SPA platforms (Gemini, Claude, NotebookLM, etc.) using `MutationObserver`.
- **Multi-language Support**: Easily switch languages (EN, RU, DE, ES, JA) directly from the extension popup.
- **CSV-driven Localization**: Add new languages instantly by just editing the `localization.csv` file without touching the code.
- **Interactive Viewer**: Fullscreen view with drag-to-move, scroll-to-zoom, and one-click PNG export to the clipboard.

## How to Install (Developer Mode)
1. Download this repository as a `.zip` file and unpack it to any folder on your computer.
2. Open your Google Chrome browser and navigate to `chrome://extensions/`.
3. Enable the **"Developer mode"** toggle in the top-right corner.
4. Click the **"Load unpacked"** button in the top-left corner.
5. Select the folder containing the unpacked files (the folder with `manifest.json`).
6. Open any web page with Mermaid diagrams and enjoy!