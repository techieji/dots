# Dotfiles

This repository uses [nix](https://nixos.org/) to automatically populate a bunch of
dotfiles and generally setup my system. This is mainly for **my use** in case I mess up
my system (it has my name and email in places).

Note that this setup is *pretty darn declarative*. Particularly:
 - Uses NixOS (duh) to configure, like, the entire system. Services, filesystems, invoking everything
   else here, you name it.
 - Uses [home manager](https://wiki.nixos.org/wiki/Home_Manager) to manage config files for most programs.
 - Uses [Impermanence](https://github.com/nix-community/impermanence) to keep system state consistent.

On this last one, important notes:
 - Both `/` and `/home` are `tmpfs`s. They are *different* `tmpfs`s, each with a max size of 16G.
   In practice, that means that these directories are wiped on boot.
 - The system is hosted on a [btrfs](https://en.wikipedia.org/wiki/Btrfs) with 2 subvolumes:
   - `@nix`: stores the nix store
   - `@persist`: stores data persisted by impermanence.
   
   The main userspace data location that is persisted is `~/Documents`.

## Features
 - Visuals:
   [hyprland](https://hypr.land/) with
   [waybar](https://github.com/Alexays/Waybar) (taskbar) and
   [hyprpaper](https://wiki.hypr.land/Hypr-Ecosystem/hyprpaper/).
   a custom [Quickshell](https://quickshell.org/) lockscreen with animated
   dawn/dusk transitions and parallel password/fingerprint authentication,
   [TheDot](https://www.gnome-look.org/p/1244392) for the cursor. A custom
   [Iosevka](https://typeof.net/Iosevka/) font patched with
   [Nerd Fonts](https://github.com/ryanoasis/nerd-fonts#font-patcher).
 - Terminal:
   [nushell](https://www.nushell.sh/) with
   [carapace](https://carapace.sh/) for completions,
   [starship](https://starship.rs/) for the prompt,
   [zoxide](https://github.com/ajeetdsouza/zoxide).
   [vim](https://www.vim.org/) with
   [ctags](https://en.wikipedia.org/wiki/ctags) support, as well as
   [UltiSnips](https://github.com/SirVer/ultisnips) and
   [VimTeX](https://github.com/lervag/vimtex).
   [Kitty](https://sw.kovidgoyal.net/kitty/) as terminal emulator.
 - Desktop tools:
   [libreoffice](https://www.libreoffice.org/),
   [speedcrunch](https://heldercorreia.bitbucket.io/speedcrunch/)
   as calculator,
   [pass](https://www.passwordstore.org/) as password manager, working with
   [tofi](https://github.com/philj56/tofi) as a frontend.
   [vicinae](https://www.vicinae.com/) for app launcher.
   [Helium](https://helium.computer/) for browser.
   [swaync](https://github.com/ErikReider/SwayNotificationCenter#configuring) for notification manager, 
   [avizo](https://github.com/heyjuvi/avizo) for brightness, audio, and mic popups.
 - Misc:
   [wluma](https://github.com/maximbaz/wluma) for content-aware display brightness and gamma control.
   [onedrive](https://github.com/abraunegg/onedrive) sync capability (command line only).
   [stylix](https://github.com/nix-community/stylix) for theming.
   [nh](https://github.com/nix-community/nh) for building the system.

## Usage
 - `nh os switch .` while in this repository
 - `nh os test .` for quick changes that don't need to be persisted
 - `nh os boot .` when doing something with the filesystem this is booting off of.
 - `dots-lock --preview` to test the fullscreen lockscreen and PAM without taking the session lock.

There's codex too, which prepared [Getting started with agentic coding](docs/agentic-coding.md).

## Persistence notes

Here is a good way to determine what directories should be persisted for userspace apps:
 - `$XDG_CONFIG_HOME` (`~/.config`) should only be written by home-manager.
 - `$XDG_CACHE_HOME` (`~/.cache`) shouldn't be persisted.
 - `$XDG_DATA_HOME` (`~/.local/share`) *should* be persisted.
 - `$XDG_STATE_HOME` (`~/.local/state`) *should* be persisted.

To determine the directories that an app uses, use [this list](https://wiki.archlinux.org/title/XDG_Base_Directory#Support).
If possible, implement workarounds so that the app adheres to XDG and then persist the path inside XDG (this will make it easier
to switch to persisting all app config if need be).

## Implementation notes
 - `hyprland.lua` is actually a nix function that returns Lua code. This is done to inject the executable
   paths.
 - `swaync.css` is also a nix function. This is because the stylix options are dumb and don't let me inject my own CSS? Actually
   this seems wrong. This is fixable.
 - Vim plugins are maintained in `home.nix`. Everything else is in `config/vimrc`.
 - Wluma manages the internal display's hardware brightness relative to the user-selected baseline. Gamma dimming and color temperature
   remain available with `wluma set dim eDP-1 20%`, `wluma set temperature eDP-1 4500K`, and the neutral resets `0%` and `neutral`.

Impurities:
 - Networking configurations are persisted instead of being in `configuration.nix`.

Adaptation notes:
 - My name and email is used in configuring git (`home.nix`).
 - My name is used to setup a user.
 - Some weird filesystem mischief is in `configuration.nix`.
 - A hashed password file (made with `mkpasswd -m sha-512` or something) must be in `/persist/secrets/<username>-password-hash`.
