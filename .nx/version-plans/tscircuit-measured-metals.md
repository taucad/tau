---
tscircuit: patch
---

Part metals render with their measured reflectance. A user glTF model exported from KiCad, such as a pin header, is read by KiCad's material palette, so its gold pins are metallic gold where they rendered as matte tan plastic. Gold, tin, copper and aluminium take their measured normal-incidence reflectance in linear light, where the linear values had been used as sRGB and so rendered darker and more saturated than the metal. KiCad's `metal silver`, the shell of a microSD socket, a tactile switch frame or a crystal can, is stainless steel rather than polished silver, and a PLCC LED's lead frame is silver plating. ENIG pads on the 3D board are the same measured gold as the pins soldered into them, where they were a darker orange. Kernel version 1.24.4.
