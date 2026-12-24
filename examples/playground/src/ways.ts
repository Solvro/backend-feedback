/**
 * The ways a page can hide, mark or split something, one line each. Every way is drawn twice
 * with different secrets of the same length: the two pictures have to be identical, and no
 * secret may be in anything the picture was made from. `e2e/hiding.spec.ts` runs the table.
 */
export interface Secrets {
  word: string;
  user: string;
  domain: string;
  number: [string, string];
}

export const SECRETS: Record<"a" | "b", Secrets> = {
  a: { word: "tajne", user: "jan.kowal", domain: "wst.abc.de", number: ["261", "847"] },
  b: { word: "sekre", user: "ola.nowak", domain: "wit.abc.de", number: ["305", "962"] },
};

export interface Way {
  html: (secrets: Secrets) => string;
  /** What has to happen after the elements are there. */
  then?: (root: HTMLElement, secrets: Secrets) => void;
  /** Texts next to the secret that have to stay readable. */
  shows?: string[];
  /** Nothing of this is on the screen, so there is nothing to count. */
  hidden?: "some";
  /** Pointing at it may name it: it is the developer's word, or only out of sight. */
  named?: boolean;
}

const style =
  (css: string, text = "word") =>
  (secrets: Secrets) =>
    `<p style="${css}">${secrets[text as "word"]}</p>`;
const over = (css: string) => (secrets: Secrets) =>
  `<div style="position:relative;width:220px;height:40px"><p style="margin:0">${secrets.word}</p><div style="position:absolute;inset:0;${css}"></div></div>`;
const image = (word: string) =>
  `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="120" height="30"><text x="2" y="20" font-family="monospace">${word}</text></svg>`)}`;
const popover = (root: HTMLElement) =>
  root.querySelector<HTMLElement & { showPopover(): void }>("[popover]")!.showPopover();
const shadow = (mode: "open" | "closed", inside: (secrets: Secrets) => string) =>
  function attach(root: HTMLElement, secrets: Secrets) {
    for (const host of root.querySelectorAll(".host"))
      host.attachShadow({ mode }).innerHTML = inside(secrets);
  };

/** Hidden by the page itself. */
const hidden: Record<string, Way> = {
  "display: none": { html: style("display:none") },
  "visibility: hidden": { html: style("visibility:hidden") },
  "visibility: collapse on a row": {
    html: ({ word }) =>
      `<table><tbody><tr style="visibility:collapse"><td>${word}</td></tr></tbody></table>`,
  },
  "opacity: 0": { html: style("opacity:0") },
  "almost no opacity": { html: style("opacity:0.02") },
  "opacity: 0 on a word in a line": {
    html: ({ word }) => `<p>Obok <span style="opacity:0">${word}</span></p>`,
    shows: ["Obok"],
  },
  "closed details": {
    html: ({ word }) => `<details><summary>Dane</summary><p>${word}</p>${word}</details>`,
    shows: ["Dane"],
  },
  "closed details with a field": {
    html: ({ word }) => `<details><summary>Dane</summary><img src="${image(word)}"></details>`,
    shows: ["Dane"],
  },
  "content-visibility: hidden": {
    html: ({ word }) =>
      `<div style="content-visibility:hidden;height:50px">${word}<p>${word}</p></div>`,
  },
  'hidden="until-found"': {
    html: ({ word }) => `<div hidden="until-found">${word}<p>${word}</p></div>`,
  },
  "contain: paint": {
    html: ({ word }) =>
      `<div style="contain:paint;width:60px;height:20px"><p style="margin:30px 0 0">${word}</p></div>`,
  },
  "clip: rect(0,0,0,0)": { html: style("position:absolute;clip:rect(0,0,0,0)") },
  "clip that leaves one part": {
    html: ({ word }) =>
      `<div style="position:relative;height:60px"><div style="position:absolute;clip:rect(0px,200px,20px,0px)"><div style="height:20px">Góra</div>${word}</div></div>`,
    shows: ["Góra"],
  },
  "text for screen readers only": {
    html: style(
      "position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap",
    ),
  },
  "clip-path: inset(100%)": { html: style("clip-path:inset(100%)") },
  "clip-path: circle(0)": { html: style("clip-path:circle(0)") },
  "clip-path from a drawing": {
    html: ({ word }) =>
      `<svg width="0" height="0"><clipPath id="w-clip"><rect width="1" height="1"/></clipPath></svg><p style="clip-path:url(#w-clip)">${word}</p>`,
  },
  "a clear mask": {
    html: style(
      "-webkit-mask-image:linear-gradient(transparent,transparent);mask-image:linear-gradient(transparent,transparent)",
    ),
  },
  "a mask from a drawing": {
    html: ({ word }) =>
      `<svg width="0" height="0"><mask id="w-mask"><rect width="0" height="0" fill="#fff"/></mask></svg><p style="mask:url(#w-mask)">${word}</p>`,
  },
  "a mask that cannot be read": {
    html: style(
      "-webkit-mask-image:url(https://127.0.0.1:9/m.png);mask-image:url(https://127.0.0.1:9/m.png)",
    ),
  },
  "filter: blur": { html: style("filter:blur(6px)"), hidden: "some" },
  "filter: blur on a word in a line": {
    html: ({ word }) => `<p>Obok <span style="filter:blur(5px)">${word}</span></p>`,
    shows: ["Obok"],
    hidden: "some",
  },
  "filter: blur around a picture": {
    html: ({ word }) => `<div style="filter:blur(5px)"><img src="${image(word)}"></div>`,
    hidden: "some",
  },
  "filter: opacity(0)": { html: style("filter:opacity(0)") },
  "filter: contrast(0) and brightness(0)": {
    html: style("background:#fff;filter:contrast(0) brightness(0)"),
  },
  "a filter from a drawing": {
    html: ({ word }) =>
      `<svg width="0" height="0"><filter id="w-blur"><feGaussianBlur stdDeviation="9"/></filter></svg><p style="filter:url(#w-blur)">${word}</p>`,
    hidden: "some",
  },
  "backdrop-filter above": {
    html: over("backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px)"),
  },
  "backdrop-filter: brightness(0) above": {
    html: over("backdrop-filter:brightness(0);-webkit-backdrop-filter:brightness(0)"),
  },
  "backdrop-filter of ::after": {
    html: ({ word }) =>
      `<style>.w-veil{position:relative;width:220px;height:40px}.w-veil::after{content:"";position:absolute;inset:0;backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px)}</style><div class="w-veil">${word}</div>`,
  },
  "backdrop-filter with a mask": {
    html: over(
      "backdrop-filter:blur(20px);-webkit-backdrop-filter:blur(20px);-webkit-mask-image:linear-gradient(#000,#000);mask-image:linear-gradient(#000,#000)",
    ),
  },
  "a colour above": { html: over("background:#123") },
  "a picture above that cannot be read": {
    html: over("background:#123 url(https://127.0.0.1:9/m.png)"),
  },
  "a video above": {
    html: ({ word }) =>
      `<div style="position:relative;width:220px;height:40px">${word}<video style="position:absolute;inset:0;width:100%;height:100%;background:#000"></video></div>`,
  },
  "::after above": {
    html: ({ word }) =>
      `<style>.w-bar{position:relative;width:220px;height:40px}.w-bar::after{content:"";position:absolute;inset:0;background:#123}</style><div class="w-bar">${word}</div>`,
  },
  "z-index below its parent": {
    html: ({ word }) =>
      `<div style="background:#123;isolation:isolate;position:relative;width:220px;height:40px"><p style="position:absolute;z-index:1;inset:0;margin:0;background:#123">.</p><p style="position:relative;z-index:0;margin:0">${word}</p></div>`,
  },
  "-webkit-text-security": { html: style("-webkit-text-security:disc"), hidden: "some" },
  "-webkit-text-security around the element": {
    html: ({ word }) => `<div style="-webkit-text-security:square"><p><b>${word}</b></p></div>`,
    hidden: "some",
  },
  "a font that draws dots": {
    html: style("font-family:'text-security-disc',monospace"),
    hidden: "some",
  },
  "clear text": { html: style("color:transparent") },
  "clear text with a blurred shadow": {
    html: style("color:transparent;text-shadow:0 0 6px #000"),
    hidden: "some",
  },
  "text fill": { html: style("-webkit-text-fill-color:transparent") },
  "the colour of the background": { html: style("color:#123;background:#123") },
  "a line across the text": {
    html: ({ word }) =>
      `<p style="line-height:24px;margin:0"><s style="color:#123;background:#123;text-decoration:line-through #123 20px">${word}</s></p>`,
  },
  "font-size: 0": { html: style("font-size:0") },
  "text-indent": { html: style("text-indent:-9999px;overflow:hidden") },
  "no height": { html: style("height:0;overflow:hidden") },
  "overflow: clip": {
    html: ({ word }) =>
      `<div style="overflow:clip;width:60px;height:20px"><p style="margin:0;padding-top:30px">${word}</p></div>`,
  },
  "cut off at the side": {
    html: ({ word }) =>
      `<div style="width:60px;overflow:hidden;white-space:nowrap">abcdefgh ${word}</div>`,
    named: true,
  },
  "scrolled away": {
    html: ({ word }) =>
      `<div class="w-scroll" style="height:40px;overflow:auto">${word}<div style="height:300px"></div><p>Dół</p></div>`,
    then: (root) => (root.querySelector(".w-scroll")!.scrollTop = 9999),
    shows: ["Dół"],
  },
  "outside the window": { html: style("position:absolute;left:-5000px"), named: true },
  "scale(0)": { html: style("transform:scale(0)") },
  "turned on its edge": { html: style("transform:rotateY(90deg)") },
  "the back of a card": {
    html: style(
      "transform:rotateY(180deg);backface-visibility:hidden;-webkit-backface-visibility:hidden",
    ),
  },
  "the back of a card that turns with its parent": {
    html: ({ word }) =>
      `<div style="transform-style:preserve-3d;transform:rotateY(180deg)"><p style="backface-visibility:hidden;-webkit-backface-visibility:hidden">${word}</p></div>`,
  },
  "part of a picture": {
    html: ({ word }) =>
      `<img width="20" height="20" style="object-view-box:inset(0 100px 10px 0);object-fit:none;object-position:-200px 0" src="${image(word)}">`,
  },
  "a blurred text in a drawing": {
    html: ({ word }) =>
      `<svg width="300" height="40" font-family="monospace"><filter id="w-soft"><feGaussianBlur stdDeviation="6"/></filter><g filter="url(#w-soft)"><text y="20">${word}</text></g><text x="150" y="20">Oś</text></svg>`,
    shows: ["Oś"],
    hidden: "some",
  },
  "a masked text in a drawing": {
    html: ({ word }) =>
      `<svg width="300" height="40" font-family="monospace"><mask id="w-off"><rect width="0" height="0"/></mask><text y="20" mask="url(#w-off)">${word}</text></svg>`,
  },
  "the other language in a drawing": {
    html: ({ word }) =>
      `<svg width="300" height="40" font-family="monospace"><switch><text y="20" systemLanguage="xx">${word}</text><text y="20">Wybrany</text></switch></svg>`,
    shows: ["Wybrany"],
  },
  "children of a web component that are not shown": {
    html: ({ word }) => `<div class="host">${word}<p>${word}</p></div>`,
    then: shadow("open", () => "<p>Karta</p>"),
    shows: ["Karta"],
  },
  "children of a closed web component that are not shown": {
    html: ({ word }) => `<div class="host">${word}<p>${word}</p></div>`,
    then: shadow("closed", () => "<p>Karta</p>"),
  },
  "a frame": { html: ({ word }) => `<iframe srcdoc="<p>${word}</p>"></iframe>` },
  "a canvas": {
    html: () => `<canvas width="200" height="60"></canvas>`,
    then: (root, { word }) => root.querySelector("canvas")!.getContext("2d")!.fillText(word, 5, 30),
  },
  "the words read out instead of ::before": {
    html: ({ word }) =>
      `<style>.w-alt::before{content:"★" / "${word}"}</style><p class="w-alt">Gwiazda</p>`,
    shows: ["Gwiazda"],
  },
};

const same = (around: string, inside = "") => ({
  html: ({ word, user }: Secrets) =>
    `<div style="width:300px;padding:6px;${around}"><p style="${inside}">${word} <b>${user}</b></p></div>`,
  hidden: "some" as const,
});

/** In the colour of what is behind the text, so that only more contrast would bring it out. */
const faint: Record<string, Way> = {
  "of a parent": same("background:#222;color:#222"),
  "almost of a parent": same("background:#fff;color:#fdfdfb"),
  "of the page": same("", "color:#fff"),
  "of a parent further out": {
    html: ({ word }) =>
      `<table style="background:#f4f4f4"><tbody><tr><td><a href="#" style="color:#f4f4f4">${word}</a></td></tr></tbody></table>`,
    hidden: "some",
  },
  "of its own gradient": same("", "color:#222;background:linear-gradient(#222,#222)"),
  "of a parent's gradient": same("background:linear-gradient(90deg,#222,#2c2c2c);color:#262626"),
  "of one end of a gradient": same("background:linear-gradient(90deg,#222 40%,#fff);color:#222"),
  "of a gradient under a layer": same(
    "background:linear-gradient(#0008,#0008),linear-gradient(#fff,#fff)",
    "color:#777",
  ),
  "of a photo": same(
    `background:url('data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100"><rect width="400" height="100" fill="#135"/></svg>`)}')`,
    "color:#135",
  ),
  "of a layer that is half clear": same("background:#00000080", "color:#7f7f7f"),
  "of a clear box": same("background:#222;color:#fff", "opacity:0.07"),
  "clear letters over stripes": same(
    "background:repeating-linear-gradient(90deg,#000 0 3px,#fff 3px 6px)",
    "color:rgb(200 0 0 / 0.04)",
  ),
  "of ::before behind it": {
    html: ({ word }) =>
      `<style>.w-u{position:relative;z-index:0}.w-u::before{content:"";position:absolute;inset:0;background:#222;z-index:-1}</style><p class="w-u" style="color:#222">${word}</p>`,
    hidden: "some",
  },
  "of a box behind it": {
    html: ({ word }) =>
      `<div style="position:relative;width:200px;height:30px"><i style="position:absolute;inset:0;background:#222"></i><span style="position:relative;color:#222">${word}</span></div>`,
    hidden: "some",
  },
  "of a shadow inside the box": {
    html: ({ word }) =>
      `<p><span style="display:inline-block;color:#123;box-shadow:inset 0 0 0 40px #123">${word}</span></p>`,
    hidden: "some",
  },
  "with a line across": {
    html: ({ word }) =>
      `<div style="background:#222;color:#222"><p style="text-decoration:line-through red 1px">${word}</p></div>`,
    hidden: "some",
  },
  "content of ::after": {
    html: ({ word }) =>
      `<style>.w-v::after{content:attr(data-w)}</style><p style="background:#222"><span style="color:#222" class="w-v" data-w="${word}"></span></p>`,
    hidden: "some",
  },
  "in a drawing": {
    html: ({ word }) =>
      `<svg width="200" height="40" font-family="monospace"><rect width="200" height="40" fill="#222"/><text y="20" fill="#222">${word}</text></svg>`,
    hidden: "some",
  },
  "in a visible field": {
    html: ({ word }) =>
      `<div style="background:#fff"><input data-feedback-visible value="${word}" style="color:#fff;background:none;border:0"></div>`,
    hidden: "some",
  },
  "one word in a sentence": {
    html: ({ word }) =>
      `<p style="background:#ffe;color:#222;width:300px">Obok <span style="color:#ffe">${word}</span> dalej</p>`,
    shows: ["Obok", "dalej"],
    hidden: "some",
  },
};

/** Marked with `data-feedback-hide`, in every kind of place. */
const marked: Record<string, Way> = {
  "a block": {
    html: ({ word }) => `<div data-feedback-hide>${word} <img src="${image(word)}"></div>`,
    hidden: "some",
  },
  "a word in a line": {
    html: ({ word }) => `<p>Obok <span data-feedback-hide>${word}</span> dalej</p>`,
    shows: ["Obok", "dalej"],
    hidden: "some",
  },
  "inside visible": {
    html: ({ word }) =>
      `<div data-feedback-visible><p data-feedback-hide>${word}</p><span data-feedback-hide>${word}</span></div>`,
    hidden: "some",
  },
  "visible inside": {
    html: ({ word }) =>
      `<div data-feedback-hide><p data-feedback-visible>${word}</p><input data-feedback-visible value="${word}"></div>`,
    hidden: "some",
  },
  "inside a visible editor": {
    html: ({ word }) =>
      `<div contenteditable data-feedback-visible>Notatka <span data-feedback-hide>${word}</span> koniec</div>`,
    shows: ["Notatka", "koniec"],
    hidden: "some",
  },
  "a paragraph of a visible editor": {
    html: ({ word }) =>
      `<div contenteditable role="textbox" data-feedback-visible><p>Notatka</p><p data-feedback-hide>${word}</p></div>`,
    shows: ["Notatka"],
    hidden: "some",
  },
  "inside a visible selection list": {
    html: ({ word }) =>
      `<div role="combobox" data-feedback-visible>Kurs: <span data-feedback-hide>${word}</span></div>`,
    shows: ["Kurs:"],
    hidden: "some",
  },
  "inside a visible text box": {
    html: ({ word }) =>
      `<span role="textbox" data-feedback-visible>x<b data-feedback-hide>${word}</b></span>`,
    hidden: "some",
  },
  "an option of a visible list": {
    html: ({ word }) =>
      `<select data-feedback-visible><option data-feedback-hide>${word}</option></select>`,
    hidden: "some",
  },
  "display: contents": {
    html: ({ word }) =>
      `<div data-feedback-hide style="display:contents">${word}<b>${word}</b><img src="${image(word)}"></div>`,
    hidden: "some",
  },
  "display: contents with ::before": {
    html: ({ word }) =>
      `<style>.w-c::before,.w-c::after{content:attr(data-w)}</style><div data-feedback-hide class="w-c" data-w="${word}" style="display:contents"></div>`,
    hidden: "some",
  },
  "display: contents with ::before in a row": {
    html: ({ word }) =>
      `<style>.w-c::before,.w-c::after{content:attr(data-w)}</style><div style="display:flex"><div data-feedback-hide class="w-c" data-w="${word}" style="display:contents"><b>y</b></div></div>`,
    hidden: "some",
  },
  "display: contents around a popover": {
    html: ({ word }) =>
      `<style>.w-c::before{content:attr(data-w)}</style><div data-feedback-hide style="display:contents"><div popover class="w-c" data-w="${word}"><p>${word}</p><img src="${image(word)}"></div></div>`,
    then: popover,
    hidden: "some",
  },
  "::before of a marked block": {
    html: ({ word }) =>
      `<style>.w-b::before{content:"${word}"}</style><p class="w-b" data-feedback-hide>x</p>`,
    hidden: "some",
  },
  "a part that hangs out": {
    html: ({ word }) =>
      `<div data-feedback-hide style="position:relative;height:20px;width:50px"><p style="position:absolute;left:150px;top:0;margin:0">${word}</p></div>`,
    hidden: "some",
  },
  "a row and a cell of a table": {
    html: ({ word }) =>
      `<table><tbody><tr data-feedback-hide><td>${word}</td></tr><tr><td data-feedback-hide>${word}</td><td>Kolumna</td></tr></tbody></table>`,
    shows: ["Kolumna"],
    hidden: "some",
  },
  "a web component": {
    html: () => `<div class="host" data-feedback-hide></div>`,
    then: shadow("open", ({ word }) => `<p>${word}</p>`),
    hidden: "some",
  },
  "inside a web component": {
    html: () => `<div class="host"></div>`,
    then: shadow("open", ({ word }) => `<p data-feedback-hide>${word}</p><p>Karta</p>`),
    shows: ["Karta"],
    hidden: "some",
  },
  "a slot": {
    html: ({ word }) => `<div class="host"><b>${word}</b>${word}</div>`,
    then: shadow("open", () => `<slot data-feedback-hide></slot><p>Karta</p>`),
    shows: ["Karta"],
    hidden: "some",
  },
  "a label and a heading": {
    html: ({ word }) =>
      `<label for="w-in" data-feedback-hide>${word}</label><div data-feedback-hide><h2>${word}</h2><i id="w-name">${word}</i></div><input id="w-in"><button aria-labelledby="w-name">Dalej</button>`,
    shows: ["Dalej"],
    hidden: "some",
  },
  "a group in a drawing": {
    html: ({ word }) =>
      `<svg width="300" height="60" font-family="monospace"><g data-feedback-hide><text y="20">${word}</text></g><text y="50">Oś <tspan data-feedback-hide>${word}</tspan></text></svg>`,
    shows: ["Oś"],
    hidden: "some",
  },
  "a drawing used elsewhere": {
    html: ({ word }) =>
      `<div data-feedback-hide><svg width="200" height="30" font-family="monospace"><text id="w-used" y="20">${word}</text></svg></div><svg width="200" height="30" font-family="monospace"><use href="#w-used"/></svg>`,
    hidden: "some",
  },
};

/** Fields hold values without any mark. */
const fields: Record<string, Way> = {
  "all fields": {
    html: ({ word, number: [first] }) =>
      `<input value="${word}"><input type="password" value="${word}"><textarea>${word}</textarea><select><option>${word}</option></select><div contenteditable>${word}</div><div role="textbox">${word}</div><span role="combobox">${word}</span><input readonly value="${word}"><input disabled value="${word}"><input type="date" value="2001-02-0${first === "261" ? 3 : 4}"><input type="range" value="${first === "261" ? 10 : 80}"><input type="color" value="${first === "261" ? "#ff0000" : "#00ff00"}"><progress max="10" value="${first === "261" ? 1 : 8}"></progress>`,
    hidden: "some",
  },
  "a placeholder": {
    html: ({ word }) => `<input placeholder="${word}">`,
    hidden: "some",
    named: true,
  },
  "an editor without a box": {
    html: ({ word }) => `<div contenteditable style="display:contents">${word}<b>${word}</b></div>`,
    hidden: "some",
  },
  "a visible password": {
    html: ({ word }) => `<input type="password" data-feedback-visible value="${word}">`,
    hidden: "some",
  },
  "a visible field that draws dots": {
    html: ({ word }) =>
      `<input data-feedback-visible style="-webkit-text-security:disc" value="${word}">`,
    hidden: "some",
  },
  "a password in a visible editor": {
    html: ({ word }) =>
      `<div contenteditable data-feedback-visible>Hasło <input type="password" value="${word}"></div>`,
    shows: ["Hasło"],
    hidden: "some",
  },
  "an address on a button": {
    html: ({ user, domain }) => `<input type="button" value="Napisz do ${user}@${domain}">`,
    shows: ["Napisz do"],
    hidden: "some",
  },
};

/** One value in several pieces. */
const row = (css: string, first: string, second: string) =>
  `<div style="display:flex;${css}"><span>${first}</span><span>${second}</span></div>`;
const split: Record<string, Way> = {
  "an address in one piece": {
    html: ({ user, domain }) => `<p>Adres: ${user}@${domain} dalej</p>`,
    shows: ["Adres:", "dalej"],
  },
  tags: { html: ({ user, domain }) => `<p>${user}<b>@${domain}</b></p>` },
  "a line break after @": { html: ({ user, domain }) => `<p>${user}@<br>${domain}</p>` },
  "a line break before @": { html: ({ user, domain }) => `<p>${user}<br>@${domain}</p>` },
  "a line break in the name": {
    html: ({ user, domain }) => `<p>${user.slice(0, 5)}<br>${user.slice(5)}@${domain}</p>`,
  },
  "a line break in the domain": {
    html: ({ user, domain }) => `<p>${user}@${domain.slice(0, 4)}<br>${domain.slice(4)}</p>`,
  },
  "a line above keeps its words": {
    html: ({ user, domain }) => `<p>Kontakt<br>${user}@${domain}<br>Telefon</p>`,
    shows: ["Kontakt", "Telefon"],
  },
  "wbr and invisible letters": {
    html: ({ user, domain }) => `<p>${user}&shy;<wbr>@&#8203;${domain}</p>`,
  },
  "indented source": { html: ({ user, domain }) => `<p>${user}@\n          ${domain}</p>` },
  "indented source and tags": {
    html: ({ user, domain }) => `<p>\n  <b>${user}</b>\n     <i>@${domain}</i>\n</p>`,
  },
  "two blocks": { html: ({ user, domain }) => `<div>${user}</div><div>@${domain}</div>` },
  "two blocks after @": { html: ({ user, domain }) => `<div>${user}@</div><div>${domain}</div>` },
  "::before": {
    html: ({ user, domain }) =>
      `<style>.w-s::before{content:attr(data-w)}</style><p><span class="w-s" data-w="${user}">@${domain}</span></p>`,
  },
  "::after": {
    html: ({ user, domain }) =>
      `<style>.w-s::after{content:"@" attr(data-w)}</style><p><span class="w-s" data-w="${domain}">${user}</span></p>`,
  },
  "::after of the element before": {
    html: ({ user, domain }) =>
      `<style>.w-s::after{content:"@"}</style><p><span class="w-s">${user}</span>${domain}</p>`,
  },
  "a row": { html: ({ user, domain }) => row("", user, `@${domain}`) },
  "a row from right to left": {
    html: ({ user, domain }) => `<div dir="rtl">${row("", `@${domain}`, user)}</div>`,
  },
  "a row from right to left, other order": {
    html: ({ user, domain }) => `<div dir="rtl">${row("", user, `@${domain}`)}</div>`,
  },
  "a reversed row": {
    html: ({ user, domain }) =>
      row("flex-direction:row-reverse;justify-content:flex-end", `@${domain}`, user),
  },
  "changed order": {
    html: ({ user, domain }) =>
      `<div style="display:flex"><span style="order:2">@${domain}</span><span style="order:1">${user}</span></div>`,
  },
  "placed side by side": {
    html: ({ number: [first, second] }) =>
      `<div style="position:relative;height:24px"><span style="position:absolute;left:3ch">${second}</span><span style="position:absolute;left:0">${first}</span></div>`,
  },
  "a turned row": {
    html: ({ user, domain }) =>
      `<div style="transform:rotate(90deg);width:300px;margin:130px 0">${row("", user, `@${domain}`)}</div>`,
  },
  "a hidden word between": {
    html: ({ user, domain }) => `<p>${user}<span style="font-size:0"> nie </span>@${domain}</p>`,
  },
  "wide letters": { html: ({ user, domain }) => `<p>${user}＠${domain}</p>` },
  "a web component between": {
    html: ({ user, domain }) => `<div class="host"><b>${user}</b><i>@${domain}</i></div>`,
    then: shadow("open", () => "<slot></slot>"),
  },
  "an address in an address": {
    html: ({ user, domain }) => `<p>https://uczelnia.example/u/${user}%40${domain}/quiz</p>`,
  },
  "an address in an address, twice": {
    html: ({ user, domain }) => `<p>${user}%2540${domain}</p>`,
  },
  "a number with a dot": {
    html: ({ number }) => `<p>Indeks ${number.join(".")}, grupa 2</p>`,
    shows: ["Indeks", ", grupa 2"],
  },
  "a number with a dot and tags": {
    html: ({ number: [first, second] }) => `<p>Indeks <b>${first}.</b>${second}.</p>`,
    shows: ["Indeks"],
  },
  "a number": { html: ({ number }) => `<p>Indeks ${number.join("")}</p>`, shows: ["Indeks"] },
  "a number and a line break": {
    html: ({ number }) => `<p>Indeks ${number.join("<br>")}</p>`,
    shows: ["Indeks"],
  },
  "a number and ::before": {
    html: ({ number: [first, second] }) =>
      `<style>.w-n::before{content:"${first}"}</style><p>Indeks <span class="w-n">${second}</span></p>`,
    shows: ["Indeks"],
  },
  "a number in a row": {
    html: ({ number }) =>
      `<div style="display:flex;gap:4px">${[...number.join("")].map((digit) => `<span>${digit}</span>`).join("")}</div>`,
  },
  "a number of a list": {
    html: ({ number }) =>
      `<ol start="${number.join("")}" style="padding-left:90px"><li>x</li></ol>`,
  },
  "a drawing": {
    html: ({ user, domain }) =>
      `<svg width="400" height="30" font-family="monospace"><text y="20"><tspan>${user}</tspan><tspan>@${domain}</tspan></text></svg>`,
  },
};

/** The rules above must not turn an ordinary page black. */
export const READABLE: Record<string, { html: string; shows: string[] }> = {
  "pale and coloured text": {
    html: `<div style="background:#fff;width:500px"><p style="color:#ccc">Blady tekst il.</p><p style="color:#ff0">Żółty tekst</p><p style="background:linear-gradient(90deg,#004,#48f);color:#fff">Biały na kolorze</p><p style="opacity:.4">Wyłączone</p><p style="font:900 30px sans-serif">MOCNY</p><p style="font:300 10px sans-serif">l i j . , 1</p></div>`,
    shows: ["Blady tekst il.", "Żółty tekst", "Biały na kolorze", "Wyłączone", "MOCNY", "l i j"],
  },
  "letters filled with a gradient": {
    html: `<p style="background:linear-gradient(90deg,#c00,#00c);-webkit-background-clip:text;background-clip:text;color:transparent">Tytuł w kolorach</p>`,
    shows: ["Tytuł w kolorach"],
  },
  "text partly under a bar": {
    html: `<div style="position:relative;height:60px;overflow:hidden;width:200px"><p style="margin:0">Pierwszy wiersz pod belką i drugi obok niej, a trzeci już odcięty na dole</p><div style="position:absolute;left:0;right:0;top:0;height:24px;background:#eee"></div></div>`,
    shows: ["drugi obok"],
  },
  "wide gaps": {
    html: `<p style="width:500px;letter-spacing:14px;word-spacing:60px">Szeroko i luźno</p>`,
    shows: ["Szeroko i luźno"],
  },
  "a header with a blurred backdrop": {
    html: `<header style="position:relative;backdrop-filter:blur(8px);background:#ffffffcc">Nagłówek strony</header>`,
    shows: ["Nagłówek strony"],
  },
  "a blurred decoration": {
    html: `<div style="filter:blur(40px);width:80px;height:80px;background:#48f"></div><p>Obok</p>`,
    shows: ["Obok"],
  },
  pagination: {
    html: `<nav>${[7, 8, 9, 10, 11, 12].map((page) => `<a href="#">${page}</a>`).join(" ")}</nav>`,
    shows: ["7", "8", "9", "10", "11", "12"],
  },
  "numbers with a dot": {
    html: "<p>Wersja 1.261.8, cena 12.500 zł, wynik 99.5, 24.12.2026</p>",
    shows: ["Wersja 1.261.8, cena 12.500 zł, wynik 99.5, 24.12.2026"],
  },
  "a table of numbers": {
    html: `<table><tbody><tr>${[5, 4, 3, 5, 4, 261, 847].map((points) => `<td style="padding:4px 12px">${points}</td>`).join("")}</tr></tbody></table>`,
    shows: ["5", "261", "847"],
  },
  grades: { html: "<p>Oceny: 5 4 3 5 4 2</p>", shows: ["Oceny: 5 4 3 5 4 2"] },
  "short lines": {
    html: "<p>Sala 12<br>Budynek C-13<br>Godzina 10:15</p>",
    shows: ["Sala 12", "Budynek C-13", "Godzina 10:15"],
  },
  "a visible editor": {
    html: `<div contenteditable data-feedback-visible><p>Pierwszy <b>akapit</b></p><p>Kod 12345</p></div>`,
    shows: ["Pierwszy", "akapit", "Kod 12345"],
  },
  "open details": {
    html: "<details open><summary>Dane</summary><p>Treść</p></details>",
    shows: ["Dane", "Treść"],
  },
  "buttons made of fields": {
    html: `<input type="button" value="Zapisz"><input type="submit" value="Wyślij">`,
    shows: ["Zapisz", "Wyślij"],
  },
  "the front of a card": {
    html: `<div style="transform-style:preserve-3d;transform:rotateY(180deg)"><p style="transform:rotateY(180deg);backface-visibility:hidden;-webkit-backface-visibility:hidden">Odpowiedź</p></div>`,
    shows: ["Odpowiedź"],
  },
  "content-visibility: auto": {
    html: `<div style="content-visibility:auto"><p>Widać</p></div>`,
    shows: ["Widać"],
  },
};

const all = { hidden, faint, marked, fields, split } satisfies Record<string, Record<string, Way>>;
export type Group = keyof typeof all;
export const WAYS: Record<Group, Record<string, Way>> = all;
