# Explicit Filter for Aurral

[![Aurral latest](https://github.com/edgedalmacio/aurral-explicit-filter/actions/workflows/aurral-latest.yml/badge.svg)](https://github.com/edgedalmacio/aurral-explicit-filter/actions/workflows/aurral-latest.yml)
[![Aurral nightly](https://github.com/edgedalmacio/aurral-explicit-filter/actions/workflows/aurral-nightly.yml/badge.svg)](https://github.com/edgedalmacio/aurral-explicit-filter/actions/workflows/aurral-nightly.yml)
[![Release](https://img.shields.io/github/v/release/edgedalmacio/aurral-explicit-filter)](https://github.com/edgedalmacio/aurral-explicit-filter/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/edgedalmacio/aurral-explicit-filter/total)](https://github.com/edgedalmacio/aurral-explicit-filter/releases)

Finds explicit songs in [Aurral](https://github.com/lklynet/aurral) by their label **and** their lyrics, lists the ones you already have, and can cancel new downloads.

An explicit label alone doesn't say much: one swear word counts the same as graphic lyrics. This plugin also counts the words, so a song with one swear word can stay.

**Removed songs are gone for good** unless you set a recycle folder. Nothing is cancelled or removed until you turn on blocking or press a **Remove** button.

## Install

1. In Aurral, open **Settings > Plugins > Install from link** and paste this repository's URL.
2. Choose a **Recycle folder** if you want to be able to get songs back. Select **Test**.
3. Turn the plugin on, leaving **Admin access** on. Open **Explicit Filter** and select **Check now**.
4. When the list looks right, turn on **Block explicit downloads**.

## What counts as explicit

| Rule | Default | Applies to |
|---|---|---|
| Strong swear words | 6 or more | Every song |
| Slurs | 2 or more | Every song |
| Sexual or drug words | 4 or more | Only songs with an explicit label |

- Labels come from Deezer and from your music files.
- Lyrics come from your music files, or from LRCLIB. If the lyrics in a file look explicit but the song has no label, LRCLIB decides, because files can have the wrong lyrics saved in them.
- A song with a label but no lyrics is never cancelled. It's listed for you to listen to.
- **Always allow** on a song or artist wins over all of this.

## New downloads

**Block explicit downloads** is off at first. The page then shows what it would have cancelled. Turn it on to:

- cancel explicit songs while they wait. The queue is read every 15 minutes, and at once when Aurral reports a new download.
- remove a new song that finished before it could be cancelled. It can show up in the Library for a moment.

## Songs you already have

The whole Library is checked once a day. Nothing you already have is removed until you press a **Remove** button. The first check can take about an hour for 10,000 songs, and continues every 15 minutes until it's done.

Explicit songs are listed by artist. Remove or always allow everything by an artist, or open the artist to see why each song is there and choose song by song. **Remove all** removes the whole list, so press **Always allow** first on what you want to keep.

Aurral treats a song on several albums as one song, so removing it removes every copy. The list says when there are other copies, and how many.

A removed song can be requested again. With **Block explicit downloads** on, it's cancelled if its lyrics are still over the limits. **Always allowed** shows what you allow, and can clear it.

Removing many songs runs in the background. Aurral's plugin pages don't update by themselves, so press **Refresh** to see how far it is.

Set a **Recycle folder** to keep removed songs for a while. A NAS recycle bin such as `#recycle` works: songs go into a hidden folder there, `.aurral-explicit-filter`, and only this plugin's own folders are emptied. Without one, songs are deleted for good.

It doesn't need any other plugin, and works alongside [Unplayed Cleanup](https://github.com/edgedalmacio/aurral-unplayed-cleanup).

## What it can't do

- **Previews still play.** Aurral streams a song before it's downloaded, and a plugin can't stop that.
- **It applies to everyone.** Aurral doesn't tell plugins who asked for a song.
- **Counting words isn't understanding them.** It can miss a song with a mature theme and no such words, songs in other languages, and songs nobody labelled or transcribed. Check the list yourself.
- **Songs under "Various Artists" can be missed.** Without the real artist, there is often no label or lyrics to find.
- **Lyrics can be wrong.** LRCLIB sometimes has a censored version, so an explicit song without a label can be missed.

Only admins can see the page. Song titles and artists are sent to Deezer and LRCLIB.

## Tests

```
node --test
node compat/run.mjs     # in a real, temporary Aurral. Needs Docker, or CONTAINER_ENGINE=podman
```

To release, raise `version` in `manifest.json` and `package.json` and push to `main`. GitHub tests it and publishes the zip that Aurral installs.

## Credits

Labels come from [Deezer](https://www.deezer.com/) and lyrics from [LRCLIB](https://lrclib.net/), a free database run by volunteers. This is a separate project, not affiliated with Aurral, Deezer or LRCLIB.

MIT license.
