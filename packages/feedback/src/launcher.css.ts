/**
 * Colours, type and shape shared by the button and the form. Every `--solvro-feedback-*`
 * property is read from the page, so an application sets them in its own style sheet. The ones
 * only the form needs are in form/styles.css, so that they do not load with the button.
 * The 45° cut comes from the strokes of the Solvro mark.
 */
export const launcherCss = `
.sfb{all:initial;color-scheme:light;font-family:var(--solvro-feedback-font,inherit);font-size:16px;line-height:1.5;color:var(--ink);
--surface:var(--solvro-feedback-surface,#fff);
--ink:var(--solvro-feedback-text,#152959);--muted:var(--solvro-feedback-muted,#53618a);
--edge:var(--solvro-feedback-edge,#7685ad);
--accent:var(--solvro-feedback-accent,#2459c9);--on-accent:var(--solvro-feedback-on-accent,#fff);
--spark:var(--solvro-feedback-spark,#408cff);
--round:var(--solvro-feedback-radius,12px);--cut:14px}
.sfb[data-theme=dark]{color-scheme:dark;
--surface:var(--solvro-feedback-surface,#17244b);
--ink:var(--solvro-feedback-text,#ebf0ff);--muted:var(--solvro-feedback-muted,#aebada);
--edge:var(--solvro-feedback-edge,#8093c8);
--accent:var(--solvro-feedback-accent,#7db0ff);--on-accent:var(--solvro-feedback-on-accent,#0d1936)}
.sfb [hidden]{display:none!important}
.sfb-dock{--x:var(--solvro-feedback-offset-x,0px);position:fixed;z-index:2147483000;right:var(--x);bottom:var(--solvro-feedback-offset-y,0px);margin:0 max(16px,env(safe-area-inset-right)) max(16px,env(safe-area-inset-bottom)) max(16px,env(safe-area-inset-left));display:grid;justify-items:end;gap:10px}
.sfb-dock[data-side=left]{right:auto;left:var(--x);justify-items:start}
.sfb-dock button{all:unset;box-sizing:border-box;cursor:pointer;font-weight:600;font-size:15px;line-height:20px;-webkit-tap-highlight-color:#0000}
.sfb-dock button:focus-visible{outline:3px solid var(--spark);outline-offset:3px;border-radius:var(--round)}
.sfb-dock .sfb-open{filter:drop-shadow(0 4px 10px rgb(10 20 50/.28));color:var(--on-accent)}
.sfb-face{display:flex;align-items:center;gap:10px;min-width:52px;height:52px;box-sizing:border-box;padding:0 14px;background:var(--accent);border-radius:var(--round);clip-path:polygon(0 0,100% 0,100% calc(100% - var(--cut)),calc(100% - var(--cut)) 100%,0 100%)}
[data-side=left] .sfb-face{clip-path:polygon(0 0,100% 0,100% 100%,var(--cut) 100%,0 calc(100% - var(--cut)))}
.sfb-face svg{width:24px;height:24px;flex:none;fill:none;stroke:currentColor;stroke-width:2.2}
.sfb-face span{display:none}
@media (min-width:640px){.sfb-face{height:48px;padding:0 20px 0 14px}.sfb-face span{display:block}}
@media (hover:hover){.sfb-open:hover .sfb-face{background:color-mix(in srgb,var(--accent),var(--ink) 18%)}}
.sfb-open[aria-busy=true] svg{animation:sfb-wait 1s infinite alternate}
@keyframes sfb-wait{to{opacity:.35}}
.sfb-fail{box-sizing:border-box;width:min(300px,calc(100vw - 32px - var(--x)));padding:14px 16px;background:var(--surface);color:var(--ink);border:1px solid var(--edge);border-radius:var(--round);box-shadow:0 8px 24px rgb(10 20 50/.22);font-size:15px;outline:none}
.sfb-fail p{margin:0}
.sfb-fail div{display:flex;gap:20px}
.sfb-fail button{padding:12px 0;color:var(--accent);text-decoration:underline}
.sfb-fail button+button{color:var(--muted)}
@media (prefers-reduced-motion:reduce){.sfb-open[aria-busy=true] svg{animation:none;opacity:.5}}
@media (forced-colors:active){.sfb-face{border:2px solid ButtonText}}
@media print{.sfb{display:none!important}}
`;
