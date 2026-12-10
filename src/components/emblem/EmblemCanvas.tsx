import { t } from '@/i18n';
// Web renderer for the emblem: the three.js canvas. Loaded lazily by Emblem3D.tsx so three.js stays out of the
// first screen's bundle. Native uses Emblem3D.native.tsx.
import { Canvas, useFrame } from '@react-three/fiber';
import { Component, type ReactNode } from 'react';
import { View } from 'react-native';
import { useReduceMotion } from '@/lib/hooks';
import { Mark } from '../Brand';
import { EmblemScene } from './Scene';

class Fallback extends Component<{ size: number; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() { return this.state.failed ? <Mark size={this.props.size * 0.55} /> : this.props.children; }
}

export default function EmblemCanvas({ size = 168 }: { size?: number }) {
  const still = useReduceMotion();
  return (
    <View style={{ width: size, height: size }} accessibilityRole="image" accessibilityLabel={t.common.emblem}>
      <Fallback size={size}>
        <Canvas style={{ width: size, height: size }} camera={{ position: [0, 0, 5.2], fov: 35 }} frameloop={still ? 'demand' : 'always'} gl={{ antialias: true, alpha: true }} dpr={[1, 2]}>
          <EmblemScene useFrame={useFrame} still={still} />
        </Canvas>
      </Fallback>
    </View>
  );
}
