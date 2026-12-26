# Tiny Apps, Perforated

This stamp album links out to 59 small web apps on grok.me. Each stamp shows a screenshot. The set links jump to sections of the album without hiding the other sets.

Open a stamp to read about the app. Use the left and right arrow keys to browse, or swipe on a touch screen. **Visit** opens the app in a new tab. Press **Escape** to return to the current stamp.

## What the marks mean

Each time you open the album, your browser checks each app. The times on the stamps show how long the replies took.

- **POSTED** means the browser could read a successful HTTP response (2xx).
- **UNREAD** means the app answered, but the browser could not read the status. The reply could be an error page.
- **HTTP** followed by a number means the browser received an error, such as 404.
- **No reply** means the check failed or timed out. You can still use **Visit**.

The design is based on the *Stamp Gallery* page (perforated stamps, foil title, 3D plaque viewer).

## Editing

- `src/build.py` holds the sets, the order and the short "kind" line for each app.
- `src/meta.json` holds each app's own page title and meta description.
- `src/template.html` is the page.
- `shots/` holds the stamp images: 480×600 JPEGs captured from the apps.

Run `python src/build.py` to rebuild `index.html`. Don't edit `index.html` by hand.

## Checks

From the project folder, run these after rebuilding. They use Python and Node.js standard libraries and do not contact the apps.

```sh
python -X utf8 -m unittest discover -s tests
node --test tests/template.test.mjs
```
