extends SceneTree

func _init() -> void:
	var args = OS.get_cmdline_user_args()
	if args.size() != 3:
		quit(2)
		return
	var root = str(args[0])
	var stem = str(args[1])
	var mode = str(args[2])
	if mode == "bundle":
		if not check_downloaded_bundle(root, stem):
			quit(1)
			return
		print("GODOT BUNDLE CHECK OK root=", root, " stem=", stem)
		quit(0)
		return
	var unlit_path = root + stem + ".tres"
	if not check_sprite_frames(unlit_path, false, root, stem):
		quit(1)
		return
	if mode == "lit":
		var lit_path = root + stem + "_lit.tres"
		if not check_sprite_frames(lit_path, true, root, stem):
			quit(1)
			return
		print("LIT COMPARISON OK: unlit and lit matched animation names, counts, speeds, loops, durations, and regions")
	print("GODOT CHECK OK root=", root, " stem=", stem, " mode=", mode)
	quit(0)

func check_downloaded_bundle(root: String, stem: String) -> bool:
	var unlit_resource = load(root + stem + ".tres")
	var lit_resource = load(root + stem + "_lit.tres")
	if unlit_resource == null or not unlit_resource is SpriteFrames or lit_resource == null or not lit_resource is SpriteFrames:
		print("BUNDLE CHECK FAILED: unlit and lit resources must both load as SpriteFrames")
		return false
	var unlit = unlit_resource as SpriteFrames
	var lit = lit_resource as SpriteFrames
	var names = unlit.get_animation_names()
	if names.is_empty() or names.size() != lit.get_animation_names().size():
		print("BUNDLE CHECK FAILED: animation counts differ or are empty")
		return false
	for animation in names:
		if not lit.has_animation(animation):
			print("BUNDLE CHECK FAILED: lit resource lacks animation ", animation)
			return false
		var count = unlit.get_frame_count(animation)
		if count < 1 or count != lit.get_frame_count(animation):
			print("BUNDLE CHECK FAILED: ", animation, " frame counts differ or are empty")
			return false
		var speed = unlit.get_animation_speed(animation)
		if speed <= 0.0 or not is_equal_approx(speed, lit.get_animation_speed(animation)) or unlit.get_animation_loop(animation) != lit.get_animation_loop(animation):
			print("BUNDLE CHECK FAILED: ", animation, " speed or loop differs")
			return false
		print("BUNDLE ANIMATION name=", animation, " frames=", count, " fps=", speed, " loop=", unlit.get_animation_loop(animation))
		for frame_index in count:
			var unlit_texture = unlit.get_frame_texture(animation, frame_index)
			var lit_texture = lit.get_frame_texture(animation, frame_index)
			if unlit_texture == null or not unlit_texture is AtlasTexture or lit_texture == null or not lit_texture is AtlasTexture:
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " is not AtlasTexture in both resources")
				return false
			var unlit_frame = unlit_texture as AtlasTexture
			var lit_frame = lit_texture as AtlasTexture
			if unlit_frame.region != lit_frame.region:
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " regions differ")
				return false
			if unlit.get_frame_duration(animation, frame_index) <= 0.0 or not is_equal_approx(unlit.get_frame_duration(animation, frame_index), lit.get_frame_duration(animation, frame_index)):
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " duration differs or is non-positive")
				return false
			var region = unlit_frame.region
			var color = unlit_frame.atlas
			if color == null or color.resource_path != root + stem + ".png":
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " has an invalid diffuse atlas")
				return false
			var atlas_size = color.get_size()
			if region.position.x < 0.0 or region.position.y < 0.0 or region.size.x <= 0.0 or region.size.y <= 0.0 or region.end.x > atlas_size.x or region.end.y > atlas_size.y:
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " out-of-bounds rectangle ", region, " against ", atlas_size)
				return false
			var canvas = lit_frame.atlas as CanvasTexture
			if canvas == null or canvas.resource_path != root + stem + "_canvas.tres":
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " has an invalid CanvasTexture atlas")
				return false
			var diffuse = canvas.diffuse_texture
			var normal = canvas.normal_texture
			if diffuse == null or normal == null or diffuse.resource_path != root + stem + ".png" or normal.resource_path != root + stem + "_n.png":
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " diffuse/normal paths are invalid")
				return false
			if diffuse.get_size() != normal.get_size() or diffuse.get_size() != atlas_size:
				print("BUNDLE CHECK FAILED: ", animation, " frame ", frame_index, " diffuse/normal/atlas dimensions differ")
				return false
			print("BUNDLE FRAME animation=", animation, " index=", frame_index, " duration=", unlit.get_frame_duration(animation, frame_index), " region=", region, " atlas=", atlas_size)
	print("BUNDLE RESOURCES OK: matching clips, durations, regions, imported diffuse/normal textures, and sibling CanvasTexture bindings")
	return true
func check_sprite_frames(path: String, expect_lit: bool, root: String, stem: String) -> bool:
	var frames_resource = load(path)
	if frames_resource == null or not frames_resource is SpriteFrames:
		print("CHECK FAILED: ", path, " did not load as SpriteFrames")
		return false
	var sprite_frames = frames_resource as SpriteFrames
	var names = sprite_frames.get_animation_names()
	if names.size() != 2 or not sprite_frames.has_animation(&"idle") or not sprite_frames.has_animation(&"run"):
		print("CHECK FAILED: ", path, " animation set was ", names, ", expected exactly [idle, run]")
		return false
	var expected_counts = {&"idle": 4, &"run": 6}
	var expected_speeds = {&"idle": 8.0, &"run": 12.0}
	var global_index = 0
	for animation in [&"idle", &"run"]:
		var count = sprite_frames.get_frame_count(animation)
		if count != expected_counts[animation]:
			print("CHECK FAILED: ", animation, " frame count ", count, ", expected ", expected_counts[animation])
			return false
		var speed = sprite_frames.get_animation_speed(animation)
		if not is_equal_approx(speed, expected_speeds[animation]):
			print("CHECK FAILED: ", animation, " speed ", speed, ", expected ", expected_speeds[animation])
			return false
		if not sprite_frames.get_animation_loop(animation):
			print("CHECK FAILED: ", animation, " loop was false, expected true")
			return false
		print("ANIMATION name=", animation, " frames=", count, " fps=", speed, " loop=true")
		for frame_index in count:
			var duration = sprite_frames.get_frame_duration(animation, frame_index)
			var texture = sprite_frames.get_frame_texture(animation, frame_index)
			if texture == null or not texture is AtlasTexture:
				print("CHECK FAILED: ", animation, " frame ", frame_index, " texture was not AtlasTexture")
				return false
			var atlas_texture = texture as AtlasTexture
			var region = atlas_texture.region
			var atlas = atlas_texture.atlas
			if atlas == null:
				print("CHECK FAILED: ", animation, " frame ", frame_index, " had no atlas")
				return false
			print("FRAME animation=", animation, " index=", frame_index, " duration=", duration, " region=", region, " atlas=", atlas.get_class(), " path=", atlas.resource_path)
			if duration <= 0.0:
				print("CHECK FAILED: ", animation, " frame ", frame_index, " non-positive duration ", duration)
				return false
			var atlas_width = atlas.get_width()
			var atlas_height = atlas.get_height()
			if atlas_width != 256 or atlas_height != 192:
				print("CHECK FAILED: ", animation, " frame ", frame_index, " atlas dimensions ", atlas_width, "x", atlas_height, ", expected 256x192")
				return false
			if region.position.x < 0.0 or region.position.y < 0.0 or region.size.x <= 0.0 or region.size.y <= 0.0 or region.end.x > atlas_width or region.end.y > atlas_height:
				print("CHECK FAILED: ", animation, " frame ", frame_index, " out-of-bounds rectangle ", region, " against 256x192 atlas")
				return false
			var expected_region = Rect2((global_index % 4) * 64, floori(float(global_index) / 4.0) * 64, 64, 64)
			if region != expected_region:
				print("CHECK FAILED: ", animation, " frame ", frame_index, " region ", region, ", expected ", expected_region)
				return false
			if expect_lit:
				if not atlas is CanvasTexture:
					print("CHECK FAILED: ", animation, " frame ", frame_index, " atlas was ", atlas.get_class(), ", expected CanvasTexture")
					return false
				var canvas = atlas as CanvasTexture
				if canvas.resource_path != root + stem + "_canvas.tres":
					print("CHECK FAILED: ", animation, " frame ", frame_index, " CanvasTexture path ", canvas.resource_path)
					return false
				var diffuse = canvas.diffuse_texture
				var normal = canvas.normal_texture
				if diffuse == null or normal == null:
					print("CHECK FAILED: ", canvas.resource_path, " missing diffuse or normal texture")
					return false
				if diffuse.resource_path != root + stem + ".png" or normal.resource_path != root + stem + "_n.png":
					print("CHECK FAILED: ", canvas.resource_path, " diffuse=", diffuse.resource_path, " normal=", normal.resource_path)
					return false
				if diffuse.get_width() != normal.get_width() or diffuse.get_height() != normal.get_height() or diffuse.get_width() != 256 or diffuse.get_height() != 192:
					print("CHECK FAILED: diffuse/normal dimensions differ or are not 256x192: diffuse=", diffuse.get_size(), " normal=", normal.get_size())
					return false
				if frame_index == 0:
					print("CANVAS diffuse=", diffuse.resource_path, " normal=", normal.resource_path, " dimensions=", diffuse.get_size())
			else:
				if atlas.resource_path != root + stem + ".png":
					print("CHECK FAILED: ", animation, " frame ", frame_index, " resolved atlas ", atlas.resource_path, ", expected ", root + stem + ".png")
					return false
			global_index += 1
	print("SPRITEFRAMES OK path=", path, " atlas_kind=", "CanvasTexture" if expect_lit else "Texture2D")
	return true
