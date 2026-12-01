import type { SceneComponent } from '../../src/three/scene/SceneContent'
import type { WirePresentation } from '../../src/types/circuit'

export interface RenderFixture {
  components: SceneComponent[]
  wires: WirePresentation[]
}
