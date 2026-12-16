/**
 * Floor Planner (§6.4): one tab per floor with the drawing canvas, a palette of things to place,
 * an inspector for the selection; plus the cable schedule, the materials take-off and a 3D view.
 */
import { lazy, Suspense } from 'react';
import { Layers } from 'lucide-react';
import { useSiteId } from '@/lib/app-state';
import { useFloorPlan } from '@/lib/queries';
import { useUrlState } from '@/lib/url-state';
import { Spinner } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { EmptyState, ErrorBox, PageHeader } from '@/components/common/common';
import { PlanTab } from './PlanTab';

const ScheduleTab = lazy(() => import('./ScheduleTab'));
const TakeoffTab = lazy(() => import('./TakeoffTab'));
// three.js is only downloaded when the 3D tab opens.
const ThreeTab = lazy(() => import('./ThreeTab'));

export default function FloorPlannerPage() {
  const siteId = useSiteId();
  const [url, setUrl] = useUrlState();
  const q = useFloorPlan(siteId);
  const tab = String(url.tab ?? 'plan');
  return (
    <div className="flex h-full flex-col">
      <PageHeader
        title="Floor Planner"
        icon={Layers}
        description="Draw walls and rooms (or trace a scan), place gear, route cables with real lengths, and turn the plan into a shopping list."
      />
      {q.error ? <ErrorBox error={q.error} /> : null}
      {!q.data ? (
        q.isLoading ? (
          <Spinner />
        ) : null
      ) : !q.data.floors.length ? (
        <EmptyState title="No floors yet" icon={Layers}>
          Add a floor in Settings → Sites, then come back to draw it.
        </EmptyState>
      ) : (
        <Tabs
          value={tab}
          onValueChange={(v) => setUrl({ tab: v === 'plan' ? undefined : v })}
          className="flex min-h-0 flex-1 flex-col"
        >
          <TabsList className="mb-3 self-start">
            <TabsTrigger value="plan">Plan</TabsTrigger>
            <TabsTrigger value="schedule">
              Cable schedule <span className="ml-1 text-muted">{q.data.runs.length}</span>
            </TabsTrigger>
            <TabsTrigger value="takeoff">Materials take-off</TabsTrigger>
            <TabsTrigger value="3d">3D</TabsTrigger>
          </TabsList>
          <TabsContent value="plan" className="min-h-0 flex-1">
            <PlanTab plan={q.data} siteId={siteId} />
          </TabsContent>
          <Suspense fallback={<Spinner />}>
            <TabsContent value="schedule">
              <ScheduleTab plan={q.data} />
            </TabsContent>
            <TabsContent value="takeoff">
              <TakeoffTab plan={q.data} siteId={siteId} />
            </TabsContent>
            <TabsContent value="3d" data-testid="view-3d">
              <ThreeTab plan={q.data} />
            </TabsContent>
          </Suspense>
        </Tabs>
      )}
    </div>
  );
}
