# Webslinger

A lightweight, static hand-tracking playground. Enable your camera, raise your index and pinky fingers, curl your middle and ring fingers, then point to shoot a web in that direction. Hand landmarks are processed in your browser; camera video is not uploaded.

## Run locally

Open the project through a local web server (camera access is restricted to HTTPS and localhost). For example:

```sh
python3 -m http.server 8000
```

Then visit `http://localhost:8000`.

The hand-tracking library and model are loaded from jsDelivr and Google Cloud Storage when the page starts, so an internet connection is required. Camera permission is requested only after you press **Enable camera**.

## Deploy to Vercel

Import this repository in Vercel and deploy it as a static site. No build command, framework preset, environment variables, or server functions are required. The site is served from the repository root; Vercel's HTTPS URL enables camera access.
