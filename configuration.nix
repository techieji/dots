# Edit this configuration file to define what should be installed on
# your system.  Help is available in the configuration.nix(5) man page
# and in the NixOS manual (accessible by running ‘nixos-help’).

{ config, pkgs, lib, inputs, hyprlandPackage, ... }:
let
  codexHarness = pkgs.writeShellApplication {
    name = "codex-harness";
    runtimeInputs = [ pkgs.bubblewrap pkgs.codex pkgs.git pkgs.jq pkgs.libnotify pkgs.python3 pkgs.sqlite ];
    text = ''exec ${pkgs.python3}/bin/python3 ${./config/codex/harness.py} "$@"'';
  };
  codexRequirements = pkgs.replaceVars ./config/codex/requirements.toml {
    harness = "${codexHarness}/bin/codex-harness";
    managedDir = "${codexHarness}/bin";
  };
in {
  imports = [
    ./hardware-configuration.nix
    ./config/local-agent
    inputs.impermanence.nixosModules.impermanence
  ];

  # Bootloader.
  boot.loader.systemd-boot.enable = true;
  boot.loader.efi.canTouchEfiVariables = true;

  # Hibernation support
  swapDevices = [{ device = "/persist/swap/swapfile"; }];
  boot.resumeDevice = "/dev/disk/by-uuid/3d3f9482-968e-46a2-b464-637b97a82845";
  boot.kernelParams = [
    "resume=/dev/disk/by-uuid/3d3f9482-968e-46a2-b464-637b97a82845"
    "resume_offset=34118607"
  ];
  powerManagement.enable = true;

  networking.hostName = "pradtop"; # Define your hostname.
  # networking.wireless.enable = true;  # Enables wireless support via wpa_supplicant.

  # Configure network proxy if necessary
  # networking.proxy.default = "http://user:password@proxy:port/";
  # networking.proxy.noProxy = "127.0.0.1,localhost,internal.domain";
 
  networking.networkmanager.enable = true;        # Enable networking
  programs.nm-applet.enable = true;         # Enable network manager applet

  # NetworkManager delegates EAP-TLS file loading to the sandboxed
  # wpa_supplicant service. Expose the persisted SecureW2 enrollment at a path
  # inside that sandbox; home directories are intentionally inaccessible.
  systemd.services.wpa_supplicant.serviceConfig.BindReadOnlyPaths = lib.mkAfter [
    "/persist/home/prajasekar/.joinnow"
  ];
  systemd.tmpfiles.rules = [
    "z /persist/home/prajasekar/.joinnow/tls-client-certs/*.p12 0640 prajasekar wpa_supplicant -"
  ];

  # Internationalisation properties.
  time.timeZone = "America/New_York";
  i18n.extraLocaleSettings = let US = "en_US.UTF-8"; in {
    defaultLocale = US; LC_ADDRESS = US; LC_IDENTIFICATION = US;
    LC_MEASUREMENT = US; LC_MONETARY = US; LC_NAME = US; LC_NUMERIC = US;
    LC_PAPER = US; LC_TELEPHONE = US; LC_TIME = US;
  };

  # Allow unfree packages
  nixpkgs.config.allowUnfree = true;

  # Enable CUPS to print documents.
  services.printing.enable = true;
  services.avahi = { enable = true; nssmdns4 = true; openFirewall = true; };

  # Enable sound with pipewire.
  services.pulseaudio.enable = false;
  security.rtkit.enable = true;
  services.pipewire = {
    enable = true;
    alsa.enable = true;
    alsa.support32Bit = true;
    pulse.enable = true;
    # If you want to use JACK applications, uncomment this
    #jack.enable = true;

    # use the example session manager (no others are packaged yet so this is enabled by default,
    # no need to redefine it in your config for now)
    #media-session.enable = true;
    wireplumber.enable = true;
  };

  hardware.bluetooth = {
    enable = true;
    powerOnBoot = true;
    settings = {
      General = { Experimental = true; };
      Policy = { AutoEnable = true; };
    };
  };
  services.blueman.enable = true;

  services.fprintd.enable = true;      # Fingerprint

  # Separate stacks let fingerprint scanning and password entry run in parallel.
  security.pam.services = {
    dots-lock-password.text = ''
      auth required ${config.security.pam.package}/lib/security/pam_unix.so
    '';
    dots-lock-fingerprint.text = ''
      auth required ${config.services.fprintd.package}/lib/security/pam_fprintd.so
    '';
  };

  fileSystems."/persist" = {
    device = "/dev/disk/by-uuid/3d3f9482-968e-46a2-b464-637b97a82845";
    fsType = "btrfs";
    options = [ "subvol=@persist" "compress=zstd" "user_subvol_rm_allowed" ];
    neededForBoot = true;
  };

  fileSystems."/nix" = {
    device = "/dev/disk/by-uuid/3d3f9482-968e-46a2-b464-637b97a82845";
    fsType = "btrfs";
    options = [ "subvol=@nix" "compress=zstd" ];
    neededForBoot = true;
  };

  fileSystems."/" = lib.mkForce {
    device = "none";
    fsType = "tmpfs";
    options = [ "defaults" "size=16G" "mode=755" ];
  };

  fileSystems."/home/prajasekar" = {       # I'm the only user after all!
    device = "none";
    fsType = "tmpfs";
    options = [ "defaults" "size=16G" "mode=755" ];
    neededForBoot = true;      # Why is this true?
  };

  environment.persistence."/persist" = {
    hideMounts = true;
    directories = [
      "/var/log"
      "/var/lib/nixos"
      "/var/lib/systemd/coredump"
      "/etc/NetworkManager/system-connections"
      "/var/lib/NetworkManager"
      "/var/lib/fprint"
    ];
    files = [
      "/etc/machine-id"
    ];
  };

  fileSystems."/mnt/data-part" = {
    device = "/dev/disk/by-uuid/3d3f9482-968e-46a2-b464-637b97a82845";
    fsType = "btrfs";
  };

  users.mutableUsers = false;
  users.users.root.hashedPassword = "!";
  users.users.prajasekar = {
    hashedPasswordFile = "/persist/secrets/prajasekar-password-hash";
    isNormalUser = true;
    description = "Pradhyum Rajasekar";
    extraGroups = [ "networkmanager" "video" "wheel" "ydotool" ];
    linger = true;
  };

  services.udev.extraRules = ''
    ACTION=="add", SUBSYSTEM=="backlight", KERNEL=="amdgpu_bl1", RUN+="${pkgs.coreutils}/bin/chgrp video /sys/class/backlight/%k/brightness", RUN+="${pkgs.coreutils}/bin/chmod g+w /sys/class/backlight/%k/brightness"
  '';

  systemd.services."getty@tty1" = {     # Autologin?
    overrideStrategy = "asDropin";
    serviceConfig.ExecStart = ["" "@${pkgs.util-linux}/sbin/agetty agetty --login-program ${config.services.getty.loginProgram} --autologin prajasekar --noclear --keep-baud %I 115200,38400,9600 $TERM"];
  };

  virtualisation.podman.enable = true;
  virtualisation.containers.enable = true;
  virtualisation.containers.registries.search = [ "docker.io" ];

  programs.gnupg.agent.enable = true;
  programs.ydotool.enable = true;        # For password menu

  services.upower.enable = true;

  # Hyprland's lid binding acquires the session lock before it suspends. Letting
  # logind suspend independently races that path and can expose the session
  # briefly on resume while the lock surface is still being established.
  services.logind.settings.Login.HandleLidSwitch = "ignore";

  programs.hyprland = {
    enable = true;
    package = hyprlandPackage;
    portalPackage = inputs.hyprland.packages.${pkgs.stdenv.hostPlatform.system}.xdg-desktop-portal-hyprland;
    withUWSM = true;
    xwayland.enable = true;
  };

  services.onedrive.enable = true;
  
  programs.weylus = { enable = true; openFirewall = true; users = [ "prajasekar" ]; };

  xdg.portal = {
    enable = true;
    extraPortals = [ pkgs.xdg-desktop-portal-gtk ];
    config.hyprland.default = [ "hyprland" "gtk" ];
  };

  stylix = {
    enable = true;
    opacity.popups = 0.5;
    #image = ./resources/backgrounds/nightscape.png;      # make modular (see home.nix)
    #polarity = "dark";
    base16Scheme = "${pkgs.base16-schemes}/share/themes/danqing.yaml";
    fonts = { monospace.name = "IosevkaRn Nerd Font"; };     # This font is technically only set in prajasekar
  };

  nix.settings.experimental-features = [ "nix-command" "flakes" ];

  environment.etc."codex/requirements.toml".source = codexRequirements;

  environment.systemPackages = with pkgs; [ python3 vim ];

  environment.shells = [ pkgs.nushell ];
  programs.starship.enable = true;           # TODO remove (starship seems to be using the global path instead of the home-manager one)

  programs.nh = {
    enable = true;
    flake = builtins.toString ./.;
    clean.enable = true;      # Autoclean service
    clean.extraArgs = "--keep-since 4d --keep 3";
  };

  # Some programs need SUID wrappers, can be configured further or are
  # started in user sessions.
  # programs.mtr.enable = true;
  # programs.gnupg.agent = {
  #   enable = true;
  #   enableSSHSupport = true;
  # };

  # List services that you want to enable:

  # Enable the OpenSSH daemon.
  # services.openssh.enable = true;

  # Open ports in the firewall.
  # networking.firewall.allowedTCPPorts = [ ... ];
  # networking.firewall.allowedUDPPorts = [ ... ];
  # Or disable the firewall altogether.
  # networking.firewall.enable = false;

  # This value determines the NixOS release from which the default
  # settings for stateful data, like file locations and database versions
  # on your system were taken. It‘s perfectly fine and recommended to leave
  # this value at the release version of the first install of this system.
  # Before changing this value read the documentation for this option
  # (e.g. man configuration.nix or on https://nixos.org/nixos/options.html).
  system.stateVersion = "25.11"; # Did you read the comment?
}
