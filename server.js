const express = require("express");
const path = require("path");
const dns = require("node:dns").promises;
const ipaddr = require("ipaddr.js");
const { Agent, fetch: safeFetch } = require("undici");

const app = express();
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(__dirname, "public")));

const saved = [
  {
    url: "https://example.edu/robotics",
    title: "Robotics club",
    snippet: "Shop hours, ride board, and the missing hex-driver thread."
  },
  {
    url: "https://example.edu/film",
    title: "Film society",
    snippet: "Thursday screening in the basement theater. Bring a chair."
  }
];

// Check that an IP address is publicly routable.
function isPublicIP(address) {
  try {
    return ipaddr.process(address).range() === "unicast";
  } catch {
    return false;
  }
}

// Validate the destination before making a request.
async function validateURL(input) {
  const url = new URL(input);

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only HTTP and HTTPS URLs are allowed.");
  }

  if (url.username || url.password) {
    throw new Error("URL credentials are not allowed.");
  }

  const hostname = url.hostname.replace(/^\[|\]$/g, "");

  const addresses = await dns.lookup(hostname, {
    all: true
  });

  if (
    addresses.length === 0 ||
    addresses.some((entry) => !isPublicIP(entry.address))
  ) {
    throw new Error("Private or local URLs are not allowed.");
  }

  return { url, addresses };
}

function extract(html) {
  const title = (html.match(/<title>([^<]*)<\/title>/i) || [, ""])[1].trim();
  const text = html.replace(/<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

  return {
    title: title || text.slice(0, 60) || "Untitled",
    snippet: text.slice(0, 240)
  };
}

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Prevent public access to internal information.
app.get("/internal", (_req, res) => {
  res.status(403).type("text/plain").send("Forbidden");
});

app.get("/", (_req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

app.post("/preview", async (req, res) => {
  const url = String(req.body.url || "").trim();

  if (!url) {
    return res.status(400).send(page("Paste a URL.", saved, null));
  }

  let validated;

  // Reject unsafe destinations before fetching.
  try {
    validated = await validateURL(url);
  } catch (err) {
    return res.status(400).send(
      page("Invalid URL. Only public HTTP and HTTPS URLs are allowed.", saved, null)
    );
  }

  // Connect using only the previously validated IP addresses.
  const dispatcher = new Agent({
    connect: {
      lookup: (_hostname, options, callback) => {
        const addresses = validated.addresses.filter(
          (entry) => !options.family || entry.family === options.family
        );

        if (addresses.length === 0) {
          return callback(new Error("No approved address available."));
        }

        if (options.all) {
          return callback(null, addresses);
        }

        callback(null, addresses[0].address, addresses[0].family);
      }
    }
  });

  try {
    const response = await safeFetch(validated.url, {
      dispatcher,
      redirect: "error",
      signal: AbortSignal.timeout(5000)
    });

    const body = await response.text();
    const card = { url, ...extract(body), status: response.status };

    res.send(page(null, saved, card));
  } catch (err) {
    res.status(502).send(page("Could not fetch that URL.", saved, null));
  } finally {
    await dispatcher.destroy();
  }
});

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function page(error, cards, fresh) {
  const list = cards
    .map(
      (card) => `<article class="card"><h2>${escapeHtml(card.title)}</h2><p>${escapeHtml(card.snippet)}</p><p class="url">${escapeHtml(card.url)}</p></article>`
    )
    .join("");

  const result = fresh
    ? `<article class="card fresh"><p class="status">${fresh.status}</p><h2>${escapeHtml(fresh.title)}</h2><p>${escapeHtml(fresh.snippet)}</p><p class="url">${escapeHtml(fresh.url)}</p></article>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Preview</title>
  <link rel="stylesheet" href="/styles.css">
</head>
<body>
  <div class="shell">
    <header class="top">
      <a class="brand" href="/"><span class="mark">Pv</span><span><strong>Preview</strong><em>Club link cards</em></span></a>
    </header>
    <main>
      <section class="hero">
        <h1>Paste a club URL. Get a card.</h1>
        <p class="lede">Preview fetches the page and keeps the title and the first lines. No account required.</p>
      </section>
      <form method="post" action="/preview" class="stack">
        <label><span>URL</span><input name="url" type="url" placeholder="https://..." required></label>
        <button type="submit">Preview</button>
      </form>
      ${error ? `<p class="flash">${escapeHtml(error)}</p>` : ""}
      ${result}
      <h2 class="section">Saved cards</h2>
      ${list}
    </main>
    <footer>Preview is unofficial. It only reads what the URL returns.</footer>
  </div>
</body>
</html>`;
}

const port = Number(process.env.PORT || 3000);
app.listen(port, "0.0.0.0", () => {
  console.log(`Preview listening on ${port}`);
});