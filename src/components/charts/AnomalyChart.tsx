import { useLanguage } from '@/contexts/LanguageContext';
import type { DataRow } from "./types";
import { useMemo } from 'react';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { AlertTriangle } from 'lucide-react';
import {
  ComposedChart, Line, Area, XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, ReferenceDot
} from 'recharts';

const fill = (text: string, params: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (_, k) => String(params[k] ?? ''));
interface AnomalyChartProps {
  data: DataRow[];
  dataKey: string;
  title: string;
  unit?: string;
  sensitivity?: number; // number of std deviations
}

export default function AnomalyChart({ data, dataKey, title, unit = '', sensitivity = 2 }: AnomalyChartProps) {
  const { t } = useLanguage();
  const analysis = useMemo(() => {
    const values = data.map(d => Number(d[dataKey]));
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const stdDev = Math.sqrt(values.reduce((s, v) => s + (v - mean) ** 2, 0) / values.length);
    
    const upperBound = mean + sensitivity * stdDev;
    const lowerBound = mean - sensitivity * stdDev;

    const enriched = data.map((d, i) => {
      const val = Number(d[dataKey]);
      const isAnomaly = val > upperBound || val < lowerBound;
      return {
        ...d,
        upperBound,
        lowerBound,
        mean,
        isAnomaly,
        anomalyValue: isAnomaly ? val : undefined,
      };
    });

    const anomalyCount = enriched.filter(d => d.isAnomaly).length;

    return { enriched, anomalyCount, mean, stdDev, upperBound, lowerBound };
  }, [data, dataKey, sensitivity]);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4" />
            {title}
          </span>
          <div className="flex items-center gap-2">
            <Badge variant={analysis.anomalyCount > 5 ? 'destructive' : analysis.anomalyCount > 0 ? 'secondary' : 'default'}>
              {fill(t('da.c.anomaliesDetected'), { n: analysis.anomalyCount })}
            </Badge>
          </div>
        </CardTitle>
        <p className="text-xs text-muted-foreground">
          μ = {analysis.mean.toFixed(1)} {unit} | σ = {analysis.stdDev.toFixed(1)} {unit} | Threshold: ±{sensitivity}σ
        </p>
      </CardHeader>
      <CardContent>
        <ResponsiveContainer width="100%" height={350}>
          <ComposedChart data={analysis.enriched}>
            <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" />
            <XAxis dataKey="date" tick={{ fontSize: 11 }} />
            <YAxis tick={{ fontSize: 11 }} />
            <Tooltip
              formatter={(value: number | string, name: string) => {
                if (name === t('da.c.normalBand')) return null;
                return [`${Number(value).toFixed(2)} ${unit}`, name];
              }}
            />
            {/* Normal band */}
            <Area
              dataKey="upperBound"
              stroke="none"
              fill="hsl(var(--primary))"
              fillOpacity={0.05}
              name={t('da.c.normalBand')}
            />
            <Area
              dataKey="lowerBound"
              stroke="none"
              fill="hsl(var(--background))"
              fillOpacity={1}
              name={t('da.c.normalBand')}
            />
            {/* Mean line */}
            <Line
              dataKey="mean"
              stroke="hsl(var(--muted-foreground))"
              strokeWidth={1}
              strokeDasharray="6 4"
              dot={false}
              name={t('da.c.mean')}
            />
            {/* Bounds */}
            <Line dataKey="upperBound" stroke="hsl(var(--destructive))" strokeWidth={1} strokeDasharray="3 3" dot={false} name="Upper Bound" />
            <Line dataKey="lowerBound" stroke="hsl(var(--destructive))" strokeWidth={1} strokeDasharray="3 3" dot={false} name="Lower Bound" />
            {/* Actual data */}
            <Line
              dataKey={dataKey}
              stroke="hsl(var(--primary))"
              strokeWidth={2}
              dot={false}
              name={t('da.c.actual')}
            />
            {/* Anomaly markers */}
            <Line
              dataKey="anomalyValue"
              stroke="none"
              dot={{ r: 5, fill: 'hsl(var(--destructive))', stroke: 'hsl(var(--destructive))' }}
              name={t('da.c.anomaly')}
              connectNulls={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </CardContent>
    </Card>
  );
}
