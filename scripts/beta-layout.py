"""Regenerate the checked-in Finder icon layout, independent of the target disk.

No Python dependency is needed to build a DMG. To change the layout, use a
temporary Python environment with ds_store==1.3.4 and mac_alias==2.2.4,
then run python3 scripts/beta-layout.py. The field definitions follow
https://ds-store.readthedocs.io/ and dmgbuild's Finder metadata conventions.
"""

from pathlib import Path
from tempfile import TemporaryDirectory
from ds_store import DSStore


def make_layout(file):
    # Coordinates are icon centres in Finder points. Leave space for labels,
    # including file extensions if the user displays them.
    icons = {
        "Pentomi.app": (150, 100),
        "Applications": (450, 100),
        "Start Here.html": (300, 262),
    }
    window = {
        "WindowBounds": "{{140, 120}, {600, 380}}",
        "ShowToolbar": False,
        "ShowStatusBar": False,
        "ShowPathbar": False,
        "ShowTabView": False,
        "ShowSidebar": False,
        "ContainerShowSidebar": False,
        "PreviewPaneVisibility": False,
    }
    view = {
        "viewOptionsVersion": 1,
        "backgroundType": 1,
        "backgroundColorRed": 0.88,
        "backgroundColorGreen": 0.97,
        "backgroundColorBlue": 0.92,
        "arrangeBy": "none",
        "gridSpacing": 100.0,
        "gridOffsetX": 0.0,
        "gridOffsetY": 0.0,
        "scrollPositionX": 0.0,
        "scrollPositionY": 0.0,
        "iconSize": 104.0,
        "textSize": 14.0,
        "labelOnBottom": True,
        "showIconPreview": False,
        "showItemInfo": False,
    }
    with DSStore.open(str(file), "w+") as ds:
        ds["."]["bwsp"] = window
        ds["."]["icvp"] = view
        ds["."]["icvl"] = ("type", b"icnv")
        ds["."]["vSrn"] = ("long", 1)
        for name, position in icons.items():
            ds[name]["Iloc"] = position

    with DSStore.open(str(file), "r") as ds:
        assert ds["."]["bwsp"] == window
        assert ds["."]["icvp"] == view
        assert {name: ds[name]["Iloc"] for name in icons} == icons


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        store = Path(directory) / ".DS_Store"
        make_layout(store)
        Path(__file__).with_name("beta-layout.dsstore").write_bytes(store.read_bytes())
