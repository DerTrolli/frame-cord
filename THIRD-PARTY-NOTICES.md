# Third-party notices

Frame Cord is licensed under the GNU General Public License v3.0 or later (see [LICENSE](LICENSE)). It is built from, or ships, the projects below. Each keeps its own licence. The release tarball carries this file, our `LICENSE.frame-cord.txt`, Electron's `LICENSE.electron.txt` and Chromium's `LICENSES.chromium.html`, and the licences of OpenVR and the Inter font as `LICENSE.openvr.txt` and `LICENSE.inter.txt` (when the overlay helpers are included).

| Project | What we use | Licence | Source |
| --- | --- | --- | --- |
| Vesktop | The whole app: Frame Cord is Vesktop at the tag in `app/UPSTREAM` plus the patches in `app/patches/` | GPL-3.0-or-later | https://github.com/Vencord/Vesktop |
| Vencord | Loaded by Vesktop at start | GPL-3.0-or-later | https://github.com/Vendicated/Vencord |
| venmic | Per-app audio for Go Live (bundled by Vesktop) | MPL-2.0 | https://github.com/Vencord/venmic |
| Electron | App runtime (version pinned by Vesktop) | MIT | https://github.com/electron/electron |
| Chromium | Inside Electron | BSD-3-Clause and others, listed in `LICENSES.chromium.html` | https://www.chromium.org |
| OpenVR SDK | `libopenvr_api.so` and headers for `vr-probe`, `fc-input-probe` and `fc-overlay` (tag and checksums in `app/vr-probe/OPENVR`) | BSD-3-Clause | https://github.com/ValveSoftware/openvr |
| Inter | Regular and SemiBold, cut down to the characters our screens use, embedded in the launch screen, welcome screen and About (`static/fonts`, licence text in `static/fonts/OFL.txt`) | OFL-1.1 | https://github.com/rsms/inter |
| Inter | The button labels in SteamVR are pictures of this font (`app/fc-overlay/src/labels.hpp`), compiled into `fc-overlay`; licence text in `LICENSE.inter.txt`. The font file itself is not shipped. | OFL-1.1 | https://github.com/rsms/inter |

Prior art we studied, no code included: [Steamcord](https://github.com/Necrosiak/Steamcord) (BSD-3-Clause), the gamescope screen share approach; [WayVR](https://github.com/wayvr-org/wayvr), SteamVR overlays on aarch64 Linux.

Frame Cord's own source files carry the GPL-3.0-or-later header. Because Vesktop and Vencord are GPL, Frame Cord must stay GPL: it cannot be relicensed as MIT.

Frame Cord is not affiliated with Discord, Valve, or the Vencord/Vesktop projects. "Discord" and "Steam Frame" are trademarks of their owners.
