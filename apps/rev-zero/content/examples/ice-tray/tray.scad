include <sizes.scad>

difference() {
    cube([across * (cube + wall) + wall, deep * (cube + wall) + wall, cube + wall]);
    cubes(cube + 0.1);
}
