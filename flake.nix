{
  description = "Configuration";

  inputs = {
    # Nix Community flakes
    nixpkgs = { url = "github:nixOS/nixpkgs/nixos-unstable"; };
    home-manager = { url = "github:nix-community/home-manager"; inputs.nixpkgs.follows = "nixpkgs"; };
    stylix = { url = "github:nix-community/stylix"; inputs.nixpkgs.follows = "nixpkgs"; };
    impermanence = { url = "github:nix-community/impermanence"; inputs.nixpkgs.follows = "nixpkgs"; };

    # Other flakes
    helium = { url = "github:FKouhai/helium2nix/main"; inputs.nixpkgs.follows = "nixpkgs"; };
    antigravity-nix = { url = "github:jacopone/antigravity-nix"; inputs.nixpkgs.follows = "nixpkgs"; };
    direnv-instant = { url = "github:Mic92/direnv-instant"; inputs.nixpkgs.follows = "nixpkgs"; };
    serena = { url = "github:oraios/serena"; inputs.nixpkgs.follows = "nixpkgs"; };
    wluma = { url = "github:maximbaz/wluma"; inputs.nixpkgs.follows = "nixpkgs"; };
    hyprland = { url = "github:hyprwm/Hyprland/v0.56.2"; inputs.nixpkgs.follows = "nixpkgs"; };
    hyprshell = { url = "github:H3rmt/hyprshell/v4.11.0-alpha.1"; inputs.nixpkgs.follows = "nixpkgs"; };
  };

  outputs = { self, nixpkgs, home-manager, stylix, ... }@inputs:
  let
    system = "x86_64-linux";
    hyprlandPackage = inputs.hyprland.packages.${system}.hyprland.overrideAttrs (old: {
      patches = (old.patches or []) ++ [ ./patches/hyprland-workspace-motion-blur.patch ];
    });
    piWeb = import ./config/pi/packages.nix { pkgs = nixpkgs.legacyPackages.${system}; };
  in {
    packages.${system} = {
      pi-web-search = piWeb.extension;
      pi-codex-usage = piWeb.codexUsageExtension;
      pi-web-search-workspace = piWeb.workspace;
      pi-web-search-tests = piWeb.test;
    };
    devShells.${system}.pi-web-search = nixpkgs.legacyPackages.${system}.mkShell {
      packages = with nixpkgs.legacyPackages.${system}; [ nodejs typescript ddgr python3Packages.trafilatura pi-coding-agent ];
      PI_WEB_PI = "${nixpkgs.legacyPackages.${system}.pi-coding-agent}/bin/pi";
    };
    checks.${system} = {
      local-agent = self.nixosConfigurations.pradtop.config.system.build.local-agent-tests;
      pi-web-search = nixpkgs.legacyPackages.${system}.runCommand "pi-web-search-check" {} ''
        ${piWeb.test}/bin/test-pi-web-search
        touch $out
      '';
    };
    nixosConfigurations.pradtop = nixpkgs.lib.nixosSystem {
      specialArgs = { inherit inputs hyprlandPackage; };
      modules = [
        ./configuration.nix
        home-manager.nixosModules.home-manager {
          home-manager.useGlobalPkgs = true;
          home-manager.useUserPackages = true;
          home-manager.extraSpecialArgs = { inherit inputs hyprlandPackage system; };
          home-manager.backupFileExtension = "bak";
          home-manager.users.prajasekar = ./home.nix;
        }
        stylix.nixosModules.stylix
      ];
    };
  };
}
