# Queensbound API

This repository hosts the JSON API data for the Queensbound NYC subway audio tour application.

## API Endpoints

The following JSON endpoints are available via GitHub Pages:

- **Subway Lines**: `https://jonwsantiago.github.io/queensbound-api/subway-lines.json`
- **Subway Stops**: `https://jonwsantiago.github.io/queensbound-api/subway-stops.json`  
- **Audio Tracks**: `https://jonwsantiago.github.io/queensbound-api/audio-tracks.json`

## Data Structure

### Subway Lines
```json
[
  {
    "id": 1,
    "name": "7 Line",
    "color": "#b934ad",
    "description": "Lorem ipsum"
  }
]
```

### Subway Stops
```json
[
  {
    "id": 1,
    "name": "Jackson Heights - Roosevelt Ave",
    "latitude": 40.746848,
    "longitude": -73.891394,
    "subway_lines": [{"id": 1, "name": "7 Line"}]
  }
]
```

### Audio Tracks
```json
[
  {
    "id": 1,
    "title": "Welcome to Jackson Heights",
    "audio_file": "/audio/jackson_heights_welcome.mp3",
    "duration": 120,
    "subway_stop": 1
  }
]
```

## Media

Audio files and images are hosted on Cloudflare R2 behind a custom domain and referenced by URL within the JSON data:

- **Audio**: `https://queensbound-media.jw-santiago.com/audio/<year>/<filename>.mp3`
- **Images**: `https://queensbound-media.jw-santiago.com/images/<filename>.png`

## Validation

`scripts/validate.mjs` checks the data files: they parse, required fields are present, references between files resolve, and media URLs are well formed. It needs Node 22 and no dependencies.

```
node scripts/validate.mjs
node scripts/validate.mjs --network
```

`--network` also sends one `HEAD` request per media URL and checks that it answers 200 with an audio or image content type. Both commands run in CI on pull requests and on pushes to `main`. Known broken records are listed in `DEFERRED` in the script with their ticket and print as warnings.

## CORS Headers

All files are served with appropriate CORS headers to allow cross-origin requests from the Queensbound mobile application.

## Deployment

This repository is automatically deployed to GitHub Pages. Any changes to the main branch will update the live API endpoints.

---

Generated for the Queensbound NYC subway audio tour application.