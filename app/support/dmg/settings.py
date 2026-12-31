app = defines["app"]  # noqa: F821 (provided by dmgbuild)
background = defines["background"]  # noqa: F821

format = "UDZO"
files = [app]
symlinks = {"Applications": "/Applications"}
icon_locations = {"Secondo.app": (166, 214), "Applications": (474, 214)}
hide_extension = ["Secondo.app"]

window_rect = ((200, 120), (640, 432))
default_view = "icon-view"
icon_size = 120
text_size = 12
show_status_bar = False
show_tab_view = False
show_toolbar = False
show_pathbar = False
show_sidebar = False
include_icon_view_settings = True
