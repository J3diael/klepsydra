# Klepsydra sync relay

A tiny Vercel function that stores one **encrypted** copy of a Klepsydra vault per sync id
(private Vercel Blob storage). The app encrypts with your vault key before upload, so this
server can't read anything. Deployed as the Vercel project `klepsydra-sync-server` (https://klepsydra-sync-server.vercel.app).
