// The secret after `#` never leaves the browser with an address. Take it out of
// the address bar too, and send it in the body of a request.
function open() {
  const secret = location.hash.slice(1);
  if (!secret) return;
  history.replaceState(null, "", location.pathname);
  const form = document.createElement("form");
  form.method = "post";
  form.action = location.pathname;
  const field = document.createElement("input");
  field.type = "hidden";
  field.name = "secret";
  field.value = secret;
  form.append(field);
  document.body.append(form);
  form.submit();
}

// Another receipt may be opened in the same tab.
addEventListener("hashchange", open);
open();
