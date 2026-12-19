# Important!!!! This file does nothing for the moment!
let
  process = a: 1;
in {
  # TODO make disabling a service also remove directories from this list
  # TODO convert this into toml?
  # Environment paths must start with /, user paths must start with ~/
  # Directories must end with /, files must end with ~
  log = [ "/var/log/" ];
  machine-id = [ "/etc/machine-id~" ];
  nixos = [ "/var/lib/nixos/" ];
  systemd = [ "/var/lib/systemd/coredump/" ];
  NetworkManager = [ "/etc/NetworkManager/system-connections/" "/var/lib/NetworkManager/" ];
  fprint = [ "/var/lib/fprint/" ];
  gpg = [ "~/.gnupg/" ];
  ssh = [ "~/.ssh/" ];

  pass = [ "~/.password-store/" ];
  zoxide = [ "~/.local/share/zoxide/" ];
  helium = [ "~/.config/net/imput.helium/" ];
  Slack = [ "~/.config/Slack/" ];
  # TODO add obsidian and discord
  Documents = [ "~/Documents/" ];
}
