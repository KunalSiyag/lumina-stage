extends SceneTree
# Usage: godot --headless --path <project> --script check_tileset.gd -- res://tiles.tres res://tiles.check.json

const BIT_NAMES := {
	"right_side": TileSet.CELL_NEIGHBOR_RIGHT_SIDE,
	"bottom_right_corner": TileSet.CELL_NEIGHBOR_BOTTOM_RIGHT_CORNER,
	"bottom_side": TileSet.CELL_NEIGHBOR_BOTTOM_SIDE,
	"bottom_left_corner": TileSet.CELL_NEIGHBOR_BOTTOM_LEFT_CORNER,
	"left_side": TileSet.CELL_NEIGHBOR_LEFT_SIDE,
	"top_left_corner": TileSet.CELL_NEIGHBOR_TOP_LEFT_CORNER,
	"top_side": TileSet.CELL_NEIGHBOR_TOP_SIDE,
	"top_right_corner": TileSet.CELL_NEIGHBOR_TOP_RIGHT_CORNER,
}

var failures := 0

func check(label: String, actual: Variant, expected: Variant) -> void:
	if actual == expected:
		print("ok   ", label, " = ", actual)
	else:
		failures += 1
		print("MISMATCH ", label, ": got ", actual, ", expected ", expected)

func v2i(a: Array) -> Vector2i:
	return Vector2i(int(a[0]), int(a[1]))

# Invalid peering-bit reads print an engine error, so only read bits used by the mode.
func valid_bit_names(mode: int) -> Array:
	var out := []
	for n: String in BIT_NAMES:
		var corner := n.ends_with("_corner")
		if mode == TileSet.TERRAIN_MODE_MATCH_CORNERS_AND_SIDES \
				or (mode == TileSet.TERRAIN_MODE_MATCH_CORNERS and corner) \
				or (mode == TileSet.TERRAIN_MODE_MATCH_SIDES and not corner):
			out.append(n)
	return out

func _init() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() != 2:
		print("usage: -- <tileset.tres> <manifest.json>")
		quit(2)
		return
	var text := FileAccess.get_file_as_string(args[1])
	var parsed: Variant = JSON.parse_string(text) if text != "" else null
	if typeof(parsed) != TYPE_DICTIONARY:
		print("BAD_INPUT cannot read manifest ", args[1])
		quit(2)
		return
	var m: Dictionary = parsed
	var res: Resource = load(args[0])
	if not (res is TileSet):
		print("BAD_INPUT not a TileSet: ", args[0])
		quit(2)
		return
	var ts: TileSet = res

	check("source_count", ts.get_source_count(), int(m.source_count))
	check("tile_size", ts.tile_size, v2i(m.tile_size))
	check("terrain_set_count", ts.get_terrain_sets_count(), int(m.terrain_set_count))
	if ts.get_source_count() < 1 or ts.get_terrain_sets_count() < 1:
		print("FAILED mismatches=", failures)
		quit(1)
		return
	var mode := ts.get_terrain_set_mode(0)
	check("terrain_mode", int(mode), int(m.terrain_mode))
	check("terrain_count", ts.get_terrains_count(0), int(m.terrain_count))
	if ts.get_terrains_count(0) > 0:
		check("terrain_name", ts.get_terrain_name(0, 0), str(m.terrain_name))
		var c: Array = m.terrain_color
		var want := Color(c[0], c[1], c[2], c[3])
		check("terrain_color approx " + str(want), ts.get_terrain_color(0, 0).is_equal_approx(want), true)

	var source := ts.get_source(ts.get_source_id(0))
	check("source_class", source.get_class(), "TileSetAtlasSource")
	if not (source is TileSetAtlasSource):
		print("FAILED mismatches=", failures)
		quit(1)
		return
	var src: TileSetAtlasSource = source
	check("texture_region_size", src.texture_region_size, v2i(m.texture_region_size))
	check("texture_present", src.texture != null, true)
	var tex_size := Vector2i.ZERO
	if src.texture != null:
		tex_size = Vector2i(src.texture.get_size())
		check("texture_path", src.texture.resource_path, str(m.texture_path))
		check("texture_size", tex_size, v2i(m.texture_size))

	var tiles: Array = m.tiles
	check("tiles_count", src.get_tiles_count(), tiles.size())
	var expected_coords := {}
	for t: Dictionary in tiles:
		expected_coords[v2i(t.atlas)] = true
	for i in src.get_tiles_count():
		var id := src.get_tile_id(i)
		if not expected_coords.has(id):
			failures += 1
			print("MISMATCH undeclared-in-manifest tile at ", id)
		var r := src.get_tile_texture_region(id)
		check("tile " + str(id) + " inside texture", Rect2i(Vector2i.ZERO, tex_size).encloses(r), true)

	# The engine drops out-of-atlas declarations, so also inspect the source text.
	var grid := src.get_atlas_grid_size()
	var re := RegEx.create_from_string("(?m)^(\\d+):(\\d+)/0 = 0$")
	var file_text := FileAccess.get_file_as_string(args[0])
	var declared := re.search_all(file_text)
	check("tile declarations in file text", declared.size(), src.get_tiles_count())
	for d in declared:
		var dc := Vector2i(int(d.get_string(1)), int(d.get_string(2)))
		if dc.x >= grid.x or dc.y >= grid.y:
			failures += 1
			print("MISMATCH declared tile ", dc, " is outside the atlas grid ", grid, " (texture ", tex_size, ", region ", src.texture_region_size, ")")

	# Invalid bits are silently retained in memory, so detect them in the source text too.
	var names := valid_bit_names(mode)
	var bit_re := RegEx.create_from_string("(?m)^(\\d+:\\d+)/0/terrains_peering_bit/(\\w+) = ")
	for b in bit_re.search_all(file_text):
		if not (b.get_string(2) in names):
			failures += 1
			print("MISMATCH tile ", b.get_string(1), " writes peering bit ", b.get_string(2), " that terrain mode ", int(mode), " does not use")

	for t: Dictionary in tiles:
		var at := v2i(t.atlas)
		var tag := "tile " + str(at) + " mask " + str(int(t.mask))
		if not src.has_tile(at):
			failures += 1
			print("MISMATCH ", tag, ": tile missing")
			continue
		var reg: Array = t.region
		check(tag + " region", src.get_tile_texture_region(at), Rect2i(int(reg[0]), int(reg[1]), int(reg[2]), int(reg[3])))
		check(tag + " alternatives", src.get_alternative_tiles_count(at), 1)
		var td: TileData = src.get_tile_data(at, 0)
		check(tag + " terrain_set", td.terrain_set, int(t.terrain_set))
		check(tag + " terrain", td.terrain, int(t.terrain))
		var peering: Dictionary = t.peering
		var keys := peering.keys()
		keys.sort()
		var want_keys := names.duplicate()
		want_keys.sort()
		check(tag + " peering keys", keys, want_keys)
		for n: String in names:
			if peering.has(n):
				check(tag + " " + n, td.get_terrain_peering_bit(BIT_NAMES[n]), int(peering[n]))

	if failures > 0:
		print("FAILED mismatches=", failures)
		quit(1)
	else:
		print("PASSED ", args[0], " tiles=", tiles.size(), " mode=", int(mode))
		quit(0)
