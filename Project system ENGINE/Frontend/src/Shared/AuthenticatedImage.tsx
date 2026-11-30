// [Layer: Shared]
// Responsibility: Renders session-authenticated backend images and videos via Blob object URLs so protected
// /api/reports/{id}/image and /api/reports/{id}/evidences/... endpoints never fail with 401 inside <img>/<video>.
// Strictly 100% arrow functions (=>), ZERO 'any', ZERO emojis.

import React from 'react';
import { Camera } from 'lucide-react';
import { useAuthenticatedImageUrl } from '@/Hooks/useAuthenticatedImageUrl';

export interface AuthenticatedImageProps
  extends Omit<React.ImgHTMLAttributes<HTMLImageElement>, 'src'> {
  readonly src?: string | null;
  readonly cacheKey?: number | string;
  readonly fallback?: React.ReactNode;
}

export const AuthenticatedImage: React.FC<AuthenticatedImageProps> = ({
  src,
  cacheKey,
  alt = 'Incident evidence',
  className = '',
  fallback,
  ...rest
}) => {
  const resolvedUrl = useAuthenticatedImageUrl(src, cacheKey);

  if (!resolvedUrl) {
    if (fallback !== undefined) {
      return <>{fallback}</>;
    }
    return (
      <div
        className={`flex items-center justify-center bg-[#3B1722]/75 text-[#E9D9D0]/80 ${className}`}
        aria-label={alt}
      >
        <Camera className="w-4 h-4 opacity-70" />
      </div>
    );
  }

  return <img src={resolvedUrl} alt={alt} className={className} {...rest} />;
};

export interface AuthenticatedVideoProps
  extends Omit<React.VideoHTMLAttributes<HTMLVideoElement>, 'src'> {
  readonly src?: string | null;
  readonly cacheKey?: number | string;
}

export const AuthenticatedVideo: React.FC<AuthenticatedVideoProps> = ({
  src,
  cacheKey,
  className = '',
  ...rest
}) => {
  const resolvedUrl = useAuthenticatedImageUrl(src, cacheKey);

  if (!resolvedUrl) {
    return (
      <div
        className={`flex items-center justify-center bg-[#3B1722]/75 text-[#E9D9D0]/80 text-xs font-mono ${className}`}
      >
        Loading evidence stream...
      </div>
    );
  }

  return <video src={resolvedUrl} className={className} {...rest} />;
};

export default AuthenticatedImage;
