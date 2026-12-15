import { type Routes } from '@angular/router';
import { HeatPicker } from './heat-picker/heat-picker';
import { TimingBoard } from './timing-board/timing-board';

/** Rotas da cronometragem. Bundle separado e enxuto (docs/arquitetura.md §6). */
export default [
  // Conceito: `:heatId` é um parâmetro de rota; a tela de pista lê o valor com ActivatedRoute.
  { path: '', component: HeatPicker, title: 'Cronometragem | RD Cronometragem' },
  { path: ':heatId', component: TimingBoard, title: 'Cronometragem | RD Cronometragem' },
] satisfies Routes;
