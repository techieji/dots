{ pkgs, ... }:
let
  web = import ./packages.nix { inherit pkgs; };
  rtkExtension = pkgs.runCommand "pi-rtk-extension" {} ''
    export HOME="$TMPDIR"
    ${pkgs.rtk}/bin/rtk init --agent pi
    install -Dm444 .pi/extensions/rtk.ts $out/rtk.ts
  '';
in {
  home.packages = [ pkgs.rtk ];
  home.file.".pi/agent/extensions/rtk.ts".source = "${rtkExtension}/rtk.ts";
  home.file.".pi/agent/extensions/web-search".source = web.extension;
  home.file.".pi/agent/extensions/codex-usage".source = web.codexUsageExtension;
}
