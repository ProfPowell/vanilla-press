/**
 * The components Vanilla Press offers in its editor: editor hints only.
 * Attributes come from each package's custom-elements.json (see manifest.js);
 * the catalog adds what manifests lack: label, content kind, defaults.
 * Static data, no fs.
 */

/** @typedef {'none'|'text'|'code'|'blocks'|'inline'} ContentKind */
/**
 * `kind: 'inline'` is inline display; every other kind is block display.
 * `codeWrap` (required for `kind: 'code'`) is how the code string sits in the
 * element. `codeLanguage` names the attribute that carries the language.
 * `icon` is a short icon name for the palette.
 * @typedef {{ tag: string, label: string, icon: string, description: string, group: string,
 *   kind: ContentKind, codeWrap?: 'text'|'template'|'script', codeLanguage?: string,
 *   defaults: Record<string, string|number|boolean>, advanced: string[], fileAttrs?: string[] }} ElementHint
 */
/**
 * `fileAttrs` (optional) names the attributes that hold an example file's address
 * (a site's `src/examples`, see src/examples): the editor offers "Choose example…" for them.
 * `attributes` (optional) is only for packages whose published tarball has no
 * custom-elements.json: their README attribute table, in AttrDef shape. It is
 * used when the manifest declares nothing for the tag; a manifest wins, except that
 * a hint attribute marked `newer: true` that it lacks is added (an attribute newer than
 * the installed manifest).
 * @typedef {ElementHint & { attributes?: import('./manifest.js').AttrDef[] }} CatalogElement
 */
/** @typedef {{ package: string, bundled?: boolean, elements: CatalogElement[] }} CatalogEntry */

/** @type {ContentKind[]} */
export const CONTENT_KINDS = ['none', 'text', 'code', 'blocks', 'inline'];

/** @type {CatalogEntry[]} */
export const CATALOG = [
  {
    package: '@profpowell/code-block',
    elements: [
      {
        // README: <code-block language="js">escaped source</code-block>
        tag: 'code-block', label: 'Code block', icon: 'code', group: 'Code',
        description: 'Syntax-highlighted code with a copy button.',
        kind: 'code', codeWrap: 'text', codeLanguage: 'language',
        defaults: { language: 'javascript' },
        fileAttrs: ['src'],
        // `lines` is Vanilla Press's own (an example file's line range); the rest the manifest declares
        attributes: [
          { name: 'src', type: 'string', description: "An example file's address: the page shows its text, read at build." },
          { name: 'lines', newer: true, type: 'string', description: 'Which lines of the example file to show: 12, 12-30 or 12- (1-based).' },
          { name: 'highlight-lines', type: 'string', description: 'Lines to mark, by the file\'s own numbers: 3, 5-7.' },
          { name: 'show-lines', type: 'string', description: 'Show line numbers.' },
          { name: 'filename', type: 'string', description: 'A file name shown above the code.' },
        ],
        advanced: ['theme', 'data-page-theme', 'lazy', 'copy-text', 'copied-text', 'show-share', 'show-download', 'no-copy', 'focus-mode', 'max-height'],
      },
    ],
  },
  {
    package: '@profpowell/browser-window',
    elements: [
      {
        // README: children are the framed content (an <img>, usually)
        tag: 'browser-window', label: 'Browser window', icon: 'browser', group: 'Frames',
        description: 'A browser chrome around a screenshot or content.',
        kind: 'blocks',
        defaults: { url: 'https://example.com', title: 'Demo' },
        fileAttrs: ['src'],
        attributes: [
          { name: 'src', type: 'string', description: "An example page's address (its URL defaults to it)." },
        ],
        advanced: ['shadow', 'device', 'device-color', 'orientation', 'show-safe-areas', 'allow', 'allowfullscreen', 'referrerpolicy'],
      },
    ],
  },
  {
    package: '@profpowell/terminal-window',
    elements: [
      {
        // README basic usage has no content: title, prompt and welcome attributes only
        tag: 'terminal-window', label: 'Terminal window', icon: 'terminal', group: 'Code',
        description: 'A terminal emulator window with a welcome message.',
        kind: 'none',
        defaults: { title: 'Terminal', prompt: '$ ', welcome: 'Welcome! Type help for commands.' },
        fileAttrs: ['session-src'],
        attributes: [
          { name: 'session-src', newer: true, type: 'string', description: "A session file's address (.session or .txt): played read-only." },
        ],
        advanced: ['theme', 'cursor-style', 'cursor-blink', 'font-family', 'font-size', 'line-height', 'typing-effect', 'typing-speed', 'show-header', 'show-controls', 'show-copy', 'show-theme-toggle', 'readonly', 'max-lines', 'enable-vfs', 'persist-history', 'force-animations'],
      },
    ],
  },
  {
    package: '@profpowell/code-playground',
    elements: [
      {
        // README feeds source through <textarea slot="html|css|js"> children, which
        // no codeWrap can express, so v1 offers settings only (html-src, css-src, js-src).
        tag: 'code-playground', label: 'Code playground', icon: 'play', group: 'Code',
        description: 'Live HTML, CSS and JS editors with a preview.',
        kind: 'none',
        // The manifest declares inherit-theme untyped (a string); the element treats it
        // as on unless its value is "false"
        defaults: { 'inherit-theme': 'true' },
        fileAttrs: ['html-src', 'css-src', 'js-src'],
        attributes: [
          { name: 'html-src', type: 'string', description: "An example .html file's address." },
          { name: 'css-src', type: 'string', description: "An example .css file's address." },
          { name: 'js-src', type: 'string', description: "An example .js file's address." },
        ],
        advanced: ['mode', 'run-mode', 'debounce', 'preview-position', 'show-console', 'persist', 'fit-preview', 'head-src'],
      },
    ],
  },
  {
    package: '@profpowell/pdf-viewer',
    elements: [
      {
        // README: <pdf-viewer src="report.pdf"></pdf-viewer>, no content
        tag: 'pdf-viewer', label: 'PDF viewer', icon: 'file', group: 'Media',
        description: 'Embeds a PDF with page, zoom and search controls.',
        kind: 'none',
        defaults: { zoom: 'fit-width' },
        advanced: ['page', 'mode', 'view', 'show-thumbnails', 'show-search', 'no-download', 'no-print', 'lazy'],
      },
    ],
  },
  {
    package: '@profpowell/bg-wc',
    elements: [
      {
        // README: heading and paragraphs sit above the rendered layer
        tag: 'bg-wc', label: 'Animated background', icon: 'image', group: 'Frames',
        description: 'Content over a generative background.',
        kind: 'blocks',
        // The manifest declares intensity untyped (a string); README: intensity="0.65" (0-1)
        defaults: { preset: 'mesh-gradient', intensity: '0.65' },
        advanced: ['palette', 'speed', 'density', 'seed', 'paused', 'pixel-ratio', 'quality', 'fit', 'motion', 'mode', 'power-save'],
      },
    ],
  },
  {
    package: '@profpowell/border-wc',
    elements: [
      {
        // README: wraps a <blockquote> or any content. The published tarball has no
        // custom-elements.json, so these names come from the README attribute table.
        tag: 'border-wc', label: 'Decorative border', icon: 'frame', group: 'Frames',
        description: 'Wraps content in an animated decorative border.',
        kind: 'blocks',
        defaults: { effect: 'squiggle', animate: true },
        advanced: ['thickness', 'speed', 'radius', 'mode', 'motion'],
        // README attribute table (no published manifest: see `attributes` in ElementHint)
        attributes: [
          {
            name: 'effect', type: 'string', description: 'The border effect.',
            enum: ['aurora', 'barber', 'chroma', 'wings', 'ants', 'lightning', 'neon', 'glitch', 'hud', 'ascii',
              'stitching', 'typewriter', 'barbed-wire', 'rope', 'scallop', 'scoop', 'zigzag', 'wave', 'deco',
              'memphis', 'opart', 'psychedelic', 'plasma', 'gooey', 'sparks', 'marquee', 'washi', 'filmstrip',
              'ticket', 'bunting', 'squiggle', 'draw'],
          },
          { name: 'color', type: 'string', description: 'Stroke/particle color (any CSS color; defaults to currentColor).' },
          { name: 'thickness', type: 'number', description: 'Stroke width in px.' },
          { name: 'speed', type: 'number', description: 'Animation duration in ms.' },
          { name: 'radius', type: 'number', description: "Corner radius in px (falls back to the host's computed border-radius)." },
          { name: 'animate', type: 'boolean', description: 'Plays the entrance/loop animation.' },
          { name: 'mode', type: 'string', description: 'Effect-specific placement mode (e.g. center).' },
          {
            name: 'motion', type: 'string', enum: ['auto', 'reduce', 'force'],
            description: 'Overrides prefers-reduced-motion: reduce forces static, force forces animation, auto honors it.',
          },
        ],
      },
    ],
  },
  {
    package: '@profpowell/marquee-wc',
    elements: [
      {
        // README: <marquee-wc speed="60" pause-on-hover> scrolling text </marquee-wc>
        tag: 'marquee-wc', label: 'Marquee', icon: 'marquee', group: 'Fun',
        description: 'Scrolling text.',
        kind: 'text',
        defaults: { speed: 50, 'pause-on-hover': true },
        advanced: ['behavior', 'gap', 'play-state', 'autofill', 'fade', 'reduced-motion', 'mode', 'unit'],
        // README attribute table and its Modes tables. The 1.7.1 manifest lists
        // these untyped, so this hint supplies types and choices (R17).
        attributes: [
          { name: 'direction', type: 'string', enum: ['left', 'right', 'up', 'down'], description: 'Scroll direction (default left).' },
          { name: 'speed', type: 'number', description: 'Pixels per second (default 50).' },
          { name: 'behavior', type: 'string', enum: ['loop', 'slide', 'alternate'], description: 'Default loop.' },
          { name: 'gap', type: 'string', description: 'CSS length between repeats; overrides --marquee-gap.' },
          { name: 'pause-on-hover', type: 'boolean', description: 'Also pauses on :focus-within.' },
          { name: 'play-state', type: 'string', enum: ['running', 'paused'], description: 'Default running.' },
          { name: 'autofill', type: 'boolean', description: 'Clone short content to fill the viewport.' },
          { name: 'fade', type: 'boolean', description: 'Apply an edge fade mask.' },
          { name: 'reduced-motion', type: 'string', enum: ['respect', 'ignore'], description: 'Default respect.' },
          {
            name: 'mode', type: 'string', description: 'A surface theme or letter-motion preset.',
            enum: ['ticker', 'breaking-news', 'code-block', 'screen-saver', 'credits', 'dot-matrix',
              'bounce', 'wave', 'march', 'pulse', 'ransom', 'pop', 'spin', 'rainbow', 'flip', 'glitch',
              'leet', 'blink', 'chase', 'invert', 'decode'],
          },
          { name: 'unit', type: 'string', enum: ['letter', 'word'], description: 'Granularity for the motion modes (default letter).' },
        ],
      },
    ],
  },
  {
    package: '@profpowell/blink-wc',
    elements: [
      {
        // README: <blink-wc>Now you see me</blink-wc> wraps a run of text in a line
        tag: 'blink-wc', label: 'Blink', icon: 'blink', group: 'Fun',
        description: 'Blinking, pulsing or stepping text, inline.',
        kind: 'inline',
        defaults: { behavior: 'blink' },
        advanced: ['min-opacity', 'count', 'steps', 'step-durations', 'step-by', 'play-state', 'pause-on-hover', 'reduced-motion', 'mode', 'unit'],
      },
    ],
  },
  {
    package: '@profpowell/image-editor',
    elements: [
      {
        // README: <image-editor src="photo.jpg"> with an optional drop-zone message child;
        // treated as settings-only
        tag: 'image-editor', label: 'Image editor', icon: 'edit-image', group: 'Media',
        description: 'Crop, rotate and filter an image in the page.',
        kind: 'none',
        defaults: {},
        advanced: ['mode', 'width', 'height', 'format', 'quality', 'max-history', 'readonly', 'no-toolbar', 'aspect-ratio'],
      },
    ],
  },
  {
    // Elements the Cook + VB bundle already ships; nothing to install per site.
    package: 'vanilla-breeze',
    bundled: true,
    elements: [
      {
        tag: 'audio-player', label: 'Audio player', icon: 'audio', group: 'Media',
        description: 'Audio with themed controls.',
        kind: 'blocks', defaults: {}, advanced: ['shuffle'],
      },
      {
        tag: 'video-player', label: 'Video player', icon: 'video', group: 'Media',
        description: 'Video with themed controls.',
        kind: 'blocks', defaults: {}, advanced: ['autoplay', 'loop', 'muted'],
      },
      {
        tag: 'image-gallery', label: 'Image gallery', icon: 'gallery', group: 'Media',
        description: 'A grid or lightbox gallery of images.',
        kind: 'blocks', defaults: { columns: '200px' }, advanced: ['gap', 'ratio', 'loop', 'captions', 'transition'],
      },
      {
        tag: 'youtube-player', label: 'YouTube video', icon: 'youtube', group: 'Embeds',
        description: 'A click-to-play YouTube embed.',
        kind: 'none', defaults: { 'video-id': '' }, advanced: ['start', 'list', 'params', 'autoplay', 'thumbnail', 'state'],
      },
      {
        tag: 'social-embed', label: 'Social embed', icon: 'share', group: 'Embeds',
        description: 'Embeds a post from a social network.',
        kind: 'none', defaults: { url: '' }, advanced: ['provider', 'theme', 'activate', 'state'],
      },
      {
        // static.html: <foot-note> elements precede <foot-notes>, which collects them into
        // a list; it wraps no authored content (R16)
        tag: 'foot-notes', label: 'Footnotes', icon: 'footnote', group: 'Layout',
        description: 'Collects the footnotes above it into a notes list or margin sidenotes.',
        kind: 'none', defaults: {}, advanced: ['data-mode', 'data-label-back', 'data-label-ref', 'data-label-heading', 'data-preview'],
      },
      {
        tag: 'accordion-wc', label: 'Accordion', icon: 'accordion', group: 'Layout',
        description: 'Grouped collapsible sections.',
        kind: 'blocks', defaults: {}, advanced: ['single', 'bordered', 'flush', 'compact', 'indicator', 'transition'],
      },
      {
        tag: 'carousel-wc', label: 'Carousel', icon: 'carousel', group: 'Layout',
        description: 'A scrolling carousel of slides.',
        kind: 'blocks', defaults: {}, advanced: ['autoplay', 'autoplay-delay', 'loop', 'item-width', 'gap', 'start', 'persist', 'transition'],
      },
      {
        tag: 'diagram-wc', label: 'Diagram', icon: 'diagram', group: 'Data',
        description: 'A diagram rendered from text source.',
        // README: source sits in a <pre><code class="language-mermaid"> child, which
        // no codeWrap expresses, so the author puts a code block inside.
        kind: 'blocks',
        defaults: { type: 'mermaid' }, advanced: ['src', 'loading', 'data-theme-base', 'min-height'],
      },
      {
        tag: 'geo-map', label: 'Map', icon: 'map', group: 'Embeds',
        description: 'A map with a marker.',
        kind: 'none', defaults: { zoom: 12 }, advanced: ['marker-color', 'provider', 'tile-url', 'interactive', 'static-only', 'src'],
      },
      {
        // Cook fills it at build from config/social.json; the editor saves it empty and
        // previews the real links. Not in an older VB manifest, so `attributes` stands in.
        tag: 'social-links', label: 'Profile links', icon: 'share', group: 'Embeds',
        description: "Links to this site's accounts, from Social.",
        kind: 'none', defaults: { variant: 'icon-label' }, advanced: ['color'],
        attributes: [
          { name: 'services', type: 'string', description: 'Comma list of service ids to show (default: all).' },
          { name: 'variant', type: 'string', enum: ['icon', 'label', 'icon-label'], description: 'How each link shows (default icon-label).' },
          { name: 'color', type: 'boolean', description: 'Use each service\'s brand colour.' },
        ],
      },
      {
        // Cook fills it at build from config/social.json and the feed snapshots; the editor
        // saves it empty and previews it from the snapshots. `accounts` holds account keys
        // (`<service>:<handle>`, comma list; empty = every visible account) and gets its own control.
        tag: 'social-feed', label: 'Social feed', icon: 'share', group: 'Embeds',
        description: 'Recent posts and releases from your accounts, from Social.',
        kind: 'none', defaults: { items: 12 }, advanced: ['height', 'hide-counts'],
        attributes: [
          { name: 'accounts', type: 'accounts', description: 'Which accounts to show (default: all visible ones).' },
          { name: 'tags', type: 'string', description: 'Comma list of hashtags, without #, to show only posts that use one (Bluesky and Mastodon).' },
          { name: 'items', type: 'number', description: 'How many posts to show first, 1 to 50 (default 12).' },
          { name: 'height', type: 'string', description: 'Height of the scrolling list, in rem, em, px or vh (default 32rem).' },
          { name: 'hide-counts', type: 'boolean', description: 'Hide reply, repost and like counts.' },
        ],
      },
      {
        // The editor saves it empty; the site build fills it from the item's catalog. One
        // `catalog-item` control (a catalog, then an item) sets both attributes.
        tag: 'item-card', label: 'Item card', icon: 'share', group: 'Embeds',
        description: 'A card for a collection item or art piece, linking to its page.',
        kind: 'none', defaults: {}, advanced: [],
        attributes: [
          { name: 'catalog', type: 'catalog-item', description: 'The collection and the item the card shows.' },
          { name: 'item', type: 'catalog-item' },
        ],
      },
      {
        // Page-only by default: scope="page" keeps a reader's choices on this page and
        // unsaved. Older VB manifests lack `scope` and the data-label-* names, so the
        // hint's attributes are added to whatever the manifest declares.
        tag: 'theme-picker', label: 'Theme picker', icon: 'palette', group: 'Layout',
        description: "Lets readers change this page's theme.",
        kind: 'none', defaults: { scope: 'page', variant: 'popover' },
        advanced: ['swatches', 'data-label-panel', 'data-label-trigger'],
        attributes: [
          { name: 'scope', newer: true, type: 'string', enum: ['site', 'page'], default: 'site', description: 'page: choices change only this page and are not saved' },
          { name: 'themes', type: 'string', description: 'Space-separated theme ids to offer, in that order (default: every theme).' },
          { name: 'variant', type: 'string', enum: ['popover', 'inline'], default: 'popover', description: 'How the picker shows (default popover).' },
          { name: 'swatches', type: 'boolean', description: 'Show a grid of swatches instead of a list; meant for a short themes list.' },
          { name: 'data-label-panel', newer: true, type: 'string', description: 'Replaces the panel heading text.' },
          { name: 'data-label-trigger', newer: true, type: 'string', description: 'Replaces the trigger button text.' },
        ],
      },
      {
        tag: 'qr-code', label: 'QR code', icon: 'qr', group: 'Embeds',
        description: 'A QR code for a link or text.',
        kind: 'none', defaults: { value: '' }, advanced: ['size', 'color', 'background', 'error-correction'],
      },
    ],
  },
];
