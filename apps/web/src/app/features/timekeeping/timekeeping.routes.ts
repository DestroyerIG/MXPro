import { type Routes } from '@angular/router';
import { TimingBoard } from './timing-board/timing-board';

/** Rotas da cronometragem. Bundle separado e enxuto (docs/arquitetura.md §6). */
export default [
  // A escolha da bateria (rota '') chega com o HeatPicker; até lá, a tela de pista abre pelo endereço.
  { path: '', component: TimingBoard, title: 'Cronometragem | MXPro' },
  { path: ':heatId', component: TimingBoard, title: 'Cronometragem | MXPro' },
] satisfies Routes;
