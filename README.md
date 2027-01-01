# Explicit Filter for Aurral

Finds explicit songs in [Aurral](https://github.com/lklynet/aurral) by their label **and** their lyrics, lists the ones you already have, and can cancel new downloads.

An explicit label alone doesn't say much: one swear word counts the same as graphic lyrics. This plugin also counts the words, so a song with one swear word can stay.

## What counts as explicit

| Rule | Default | Applies to |
|---|---|---|
| Strong swear words | 6 or more | Every song |
| Slurs | 2 or more | Every song |
| Sexual or drug words | 4 or more | Only songs with an explicit label |

- Labels come from Deezer and from your music files.
- Lyrics come from your music files, or from LRCLIB.
- A song with a label but no lyrics is never cancelled. It's listed for you to listen to.
- Your own **Always allow** and **Block** lists win over all of this. Songs on your block list still show what was found in their lyrics.

## New downloads

**Block explicit downloads** is off at first. The page then shows what it would have cancelled. Turn it on to:

- cancel explicit songs while they wait. The queue is read every 15 minutes, and at once when Aurral reports a new download.
- remove a new song that finished before it could be cancelled. It can show up in the Library for a moment.

## Songs you already have

The whole Library is checked once a day. Nothing you already have is removed until you press a **Remove** button. The first check can take about an hour for 10,000 songs, and continues every 15 minutes until it's done.

Everything explicit is in one list: songs judged by their lyrics, and songs or artists you blocked yourself. Each one shows why it's there.

- **Remove** or **Always allow** one song.
- **Select several songs** has tick boxes, in groups of 20.
- **Explicit songs by artist** removes or allows one artist's songs at a time.
- **Remove all** removes the whole list. Press **Always allow** first on what you want to keep.

Removed songs go on your block list, so they don't come back. **Your lists** shows what you block and allow, and can clear either list.

Removing many songs runs in the background. Aurral's plugin pages don't update by themselves, so press **Refresh** to see how far it is.

Set a **Recycle folder** to keep removed songs for a while. A NAS recycle bin such as `#recycle` works: songs go into a hidden folder there, `.aurral-explicit-filter`, and only this plugin's own folders are emptied. Without one, songs are deleted for good.

It doesn't need any other plugin, and works alongside [Unplayed Cleanup](https://github.com/edgedalmacio/aurral-unplayed-cleanup).

## What it can't do

- **Previews still play.** Aurral streams a song before it's downloaded, and a plugin can't stop that.
- **It applies to everyone.** Aurral doesn't tell plugins who asked for a song.
- **Counting words isn't understanding them.** It can miss a song with a mature theme and no such words, songs in other languages, and songs nobody labelled or transcribed. Check the list yourself.

Only admins can see the page. Song titles and artists are sent to Deezer and LRCLIB.

## Tests

```
node --test
node compat/run.mjs     # in a real, temporary Aurral. Needs Docker, or CONTAINER_ENGINE=podman
```
