/* Popup-blocking player wrapper Worker.
   Loads TARGET in a sandboxed iframe: the sandbox has no allow-popups and no
   allow-top-navigation, so the inner page cannot open popup tabs or move the
   top page. TARGET is set in wrangler.popup.jsonc (vars.TARGET) or defaults
   to the URL below.
   Local run: npx wrangler dev -c wrangler.popup.jsonc
   Deploy:    npx wrangler deploy -c wrangler.popup.jsonc */

const DEFAULT_TARGET = 'https://play.jewsonpro.workers.dev';

export default {
  async fetch(request, env) {
    const TARGET = String((env && env.TARGET) || DEFAULT_TARGET).replace(/\/+$/, '');
    const incoming = new URL(request.url);

    const playerURL = TARGET + incoming.pathname + incoming.search;

    const safeURL = playerURL
      .replace(/&/g, '&amp;')
      .replace(/"/g, '&quot;');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Movie Player</title>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body {
  width: 100%;
  height: 100%;
  background: #000;
  overflow: hidden;
}

iframe {
  width: 100%;
  height: 100%;
  border: 0;
  display: block;
}
</style>
</head>

<body>

<iframe
  src="${safeURL}"
  sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-presentation"
  allow="autoplay; fullscreen; picture-in-picture; encrypted-media"
  referrerpolicy="strict-origin-when-cross-origin"
  allowfullscreen>
</iframe>

</body>
</html>`;

    return new Response(html, {
      headers: {
        'Content-Type': 'text/html; charset=UTF-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
      }
    });
  }
};
