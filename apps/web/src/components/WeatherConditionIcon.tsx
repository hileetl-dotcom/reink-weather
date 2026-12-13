import CloudIcon from '@mui/icons-material/Cloud';
import DehazeIcon from '@mui/icons-material/Dehaze';
import GrainIcon from '@mui/icons-material/Grain';
import HelpIcon from '@mui/icons-material/Help';
import ThunderstormIcon from '@mui/icons-material/Thunderstorm';
import WaterDropIcon from '@mui/icons-material/WaterDrop';
import WbCloudyIcon from '@mui/icons-material/WbCloudy';
import WbSunnyIcon from '@mui/icons-material/WbSunny';
import type { SvgIconProps } from '@mui/material/SvgIcon';
import type { WeatherCondition } from '@weather/shared';

interface WeatherConditionIconProps extends Omit<SvgIconProps, 'color'> {
  condition: WeatherCondition;
}

const CONDITION_COLORS: Record<WeatherCondition, string> = {
  clear: '#f59e0b',
  partly_cloudy: '#0284c7',
  cloudy: '#64748b',
  rain: '#0ea5e9',
  heavy_rain: '#1d4ed8',
  thunderstorm: '#7c3aed',
  fog: '#94a3b8',
  unknown: '#94a3b8',
};

export function WeatherConditionIcon({ condition, sx, ...rest }: WeatherConditionIconProps) {
  const color = CONDITION_COLORS[condition];
  const mergedSx = { color, ...sx };

  switch (condition) {
    case 'clear':
      return <WbSunnyIcon sx={mergedSx} {...rest} />;
    case 'partly_cloudy':
      return <WbCloudyIcon sx={mergedSx} {...rest} />;
    case 'cloudy':
      return <CloudIcon sx={mergedSx} {...rest} />;
    case 'rain':
      return <WaterDropIcon sx={mergedSx} {...rest} />;
    case 'heavy_rain':
      return <GrainIcon sx={mergedSx} {...rest} />;
    case 'thunderstorm':
      return <ThunderstormIcon sx={mergedSx} {...rest} />;
    case 'fog':
      return <DehazeIcon sx={mergedSx} {...rest} />;
    default:
      return <HelpIcon sx={mergedSx} {...rest} />;
  }
}
