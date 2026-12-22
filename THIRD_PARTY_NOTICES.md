# Third-party components

SameReply's own code is GPL-3.0-only. Third-party components keep their licenses.
The checked-in npm lockfile is the reference for the source checkout, not an
inventory of an installer.

| Component | License or notice location |
| --- | --- |
| Provider marks | Original site icons from [ChatGPT](https://chatgpt.com/cdn/assets/startup-v2/optimized/assets/favicon.6a33781f61.svg), [Gemini](https://www.gstatic.com/lamda/images/gemini_sparkle_4g_512_lt_f94943af3be039176192d.png) and [Claude](https://claude.ai/favicon.svg). Used to identify the services; trademarks belong to their respective owners. |
| Baileys | MIT, shipped by the Baileys npm package. The WhatsApp integration is unofficial. |
| libsignal 7.x | MIT, see the resolved package's `LICENSE`. This replaces the GPL-3.0 libsignal 6.x from earlier builds. |
| baileys-core, protococktail | MIT. Keep the resolved packages' notices, including `baileys-core/THIRD_PARTY_LICENSES.md` and `protococktail/LICENSE`. |
| Electron | MIT; the Electron runtime includes Chromium and third-party notices, including `LICENSES.chromium.html`. |
| Nunito wordmark font (the letters of SameReply only) | SIL Open Font License 1.1, [font notice](public/fonts/nunito-OFL.txt). |
| Express, Pino, QRCode, ImapFlow, Nodemailer, MailParser, jose, OpenAI SDK, tinyld | Keep each package's own notices and the notices of the transitive packages actually shipped. See the npm lockfile and the license files in the resolved packages. |
| Optional voice: Astral uv, managed CPython, faster-whisper, CTranslate2, PyAV, FFmpeg libraries, Systran faster-whisper multilingual weights (Tiny, Base, Small, Medium, Large v3; revisions in public/voice-models.json) | Downloaded separately, not bundled. See the upstream uv release, the Python distribution's licenses, the pinned model card, and the notices of the exact Python wheels and linked media libraries chosen per platform. |

Before distributing a binary, generate its inventory from the final artifact,
include those license/attribution files, and make available the corresponding
source and build instructions required by the licenses. Confirm rights for the
two WhatsApp integration sections marked as adapted from another project
before publication. Review the actual FFmpeg/codec build separately if bundled.
Never include the developer's `data/` directory, user profiles, private keys,
tokens or local backups. No public installer has been produced by this change.
